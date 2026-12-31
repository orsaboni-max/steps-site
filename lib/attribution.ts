import { createHmac, randomUUID } from 'node:crypto';
import { get, put, list } from '@vercel/blob';

export type RecordData = Record<string, any>;
const PREFIX = 'website-attribution/v1/';
export function pathOnly(value: unknown): string {
  if (typeof value !== 'string' || !/^\/(?:[a-z0-9-]+\.html)?$/i.test(value)) return '';
  return value;
}
export function cleanText(value: unknown, max = 120): string {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f;|]/g, ' ').trim().slice(0, max) : '';
}
export function attribution(raw: unknown, page: unknown, consent: unknown): RecordData {
  const r = raw && typeof raw === 'object' ? raw as RecordData : {};
  const result: RecordData = { submitted_page: pathOnly(page) || '/', consent: consent === 'granted' ? 'granted' : 'not_granted', source: 'unknown', medium: 'unknown', landing: '' };
  // Cross-page marketing history is used only with the visitor's current consent.
  if (consent !== 'granted') return result;
  for (const key of ['utm_source','utm_medium','utm_campaign','utm_content','utm_term','ad_id','gclid','fbclid']) {
    const text = cleanText(r[key], 200); if (text) result[key] = text;
  }
  result.landing = pathOnly(r.landing);
  try {
    const u = new URL(r.ref);
    if (u.protocol === 'https:' && /(^|\.)(google\.com|google\.co\.il|bing\.com|duckduckgo\.com|yahoo\.com|chatgpt\.com|perplexity\.ai|facebook\.com|instagram\.com)$|^copilot\.microsoft\.com$/.test(u.hostname)) result.ref = u.origin + '/';
  } catch {}
  result.source = result.utm_source || (result.ref ? new URL(result.ref).hostname : 'unknown');
  result.medium = result.utm_medium || (result.gclid || result.fbclid ? 'click_id_present' : result.ref ? 'referrer' : 'unknown');
  return result;
}

export function personKey(phone: string): string {
  if (!process.env.ATTRIBUTION_SECRET) throw new Error('attribution_not_configured');
  return createHmac('sha256', process.env.ATTRIBUTION_SECRET).update(phone).digest('hex');
}
export function requestId(value: unknown): string {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value) ? value.toLowerCase() : randomUUID();
}
export function arboxUserId(body: any): number | null {
  if (body?.statusCode && Number(body.statusCode) >= 400 || body?.error || body?.success === false) return null;
  const id = Number(body?.data?.user_id ?? body?.user_id);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export const ledger = {
  async read(id: string): Promise<RecordData | null> {
    const blob = await get(PREFIX + id + '.json', { access: 'private', useCache: false });
    return blob?.statusCode === 200 ? new Response(blob.stream as any).json() : null;
  },
  async write(id: string, data: RecordData, overwrite = false) {
    await put(PREFIX + id + '.json', JSON.stringify(data), { access: 'private', addRandomSuffix: false, allowOverwrite: overwrite, contentType: 'application/json', cacheControlMaxAge: 60 });
  },
  async all(): Promise<RecordData[]> {
    const rows: RecordData[] = []; let cursor: string | undefined;
    do {
      const page = await list({ prefix: PREFIX, limit: 200, cursor });
      for (const blob of page.blobs) {
        const id = blob.pathname.slice(PREFIX.length, -5);
        const row = await this.read(id); if (row) rows.push(row);
      }
      cursor = page.hasMore ? page.cursor : undefined;
      if (rows.length > 2000) throw new Error('ledger_limit');
    } while (cursor);
    return rows;
  },
};

/* The storage may be slow, suspended (Vercel Hobby quota: 16/12/2026, two weeks of a blocked form) or down.
   The SDK retries for many seconds, so each call gets a short limit of its own. */
const STORAGE_MS = 4000;
function limited<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: any;
  return Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error('storage_timeout')), ms); })])
    .finally(() => clearTimeout(timer));
}
/* Without storage, the only guard against a double submit is this instance's memory: inquiry id -> person + outcome. */
const WITHOUT_STORAGE = new Map<string, { person: string; done: boolean }>();

function answerFor(existing: RecordData, record: RecordData) {
  if (existing.person_key !== record.person_key) return { status: 409, error: 'inquiry_conflict' };
  return existing.arbox_user_id ? { status: 200, ok: true } : { status: 409, error: 'inquiry_pending' };
}

/** The customer's lead reaches the CRM even when the measurement storage is unavailable: only the attribution record is lost. */
async function leadWithoutStorage(record: RecordData, create: () => Promise<any>) {
  const id = record.inquiry_id, seen = WITHOUT_STORAGE.get(id);
  if (seen) return answerFor({ person_key: seen.person, arbox_user_id: seen.done }, record);
  if (WITHOUT_STORAGE.size > 5000) WITHOUT_STORAGE.clear();
  const claim = { person: record.person_key, done: false };
  WITHOUT_STORAGE.set(id, claim);
  console.error('attribution_storage_unavailable', id);
  let response;
  try { response = await create(); } catch { return { status: 409, error: 'inquiry_pending' }; }
  if (!arboxUserId(response)) return { status: 409, error: 'inquiry_pending' };
  claim.done = true;
  return { status: 200, ok: true };
}

/** With storage: a durable reservation precedes the CRM write, and an uncertain request is never replayed. */
export async function trackedLead(record: RecordData, create: () => Promise<any>, store = ledger, storageMs = STORAGE_MS) {
  // This instance already handled it while the storage was unavailable: its answer is newer than any late write.
  if (WITHOUT_STORAGE.has(record.inquiry_id)) return leadWithoutStorage(record, create);
  // Marks our own reservation, so a write that landed late or lost its response is not mistaken for another submit.
  record = { ...record, attempt: randomUUID() };
  let existing: RecordData | null;
  try { existing = await limited(store.read(record.inquiry_id), storageMs); }
  catch { return leadWithoutStorage(record, create); }
  if (existing) return answerFor(existing, record);
  try { await limited(store.write(record.inquiry_id, record), storageMs); }
  catch {
    // A concurrent submission holds the reservation, or the storage failed. Only a second read can tell which.
    let claimed: RecordData | null = null;
    try { claimed = await limited(store.read(record.inquiry_id), storageMs); } catch { /* storage is down */ }
    if (!claimed) return leadWithoutStorage(record, create);
    if (claimed.attempt !== record.attempt) return answerFor(claimed, record);
  }
  let response;
  try { response = await create(); }
  catch { return { status: 409, error: 'inquiry_pending' }; }
  const id = arboxUserId(response);
  if (!id) return { status: 409, error: 'inquiry_pending' };
  const complete = { ...record, arbox_user_id: id, state: 'linked' };
  for (let i = 0; i < 3; i++) {
    try { await limited(store.write(record.inquiry_id, complete, true), storageMs); return { status: 200, ok: true }; }
    catch { /* Retry storage only. Never repeat the successful CRM write. */ }
  }
  console.error('attribution_link_pending', record.inquiry_id, id);
  // CRM succeeded. Do not invite a duplicate submission; the private pending record remains.
  return { status: 200, ok: true };
}
