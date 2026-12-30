import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => fs.readFileSync(root + file, 'utf8');
const home = read('index.html');
import { visibleFaq, schemaFaq } from './faq-extract.mjs';
const flush = () => new Promise(resolve => setImmediate(resolve));

test('reformer timetable excludes mat Pilates while keeping reformer classes', () => {
  const html = read('pilates.html');
  const context = {};
  vm.runInNewContext(html.slice(html.indexOf('  function isPilates(nm)'), html.indexOf('  function mkEl(tag,cls)')), context);
  for (const name of ['פילאטיס מכשירים', 'פ. מכשירים - נשים בלבד', 'פילאטיס מתקדמים', 'רפורמר', 'Reformer Pilates']) {
    assert.equal(context.isPilates(name), true, name);
  }
  for (const name of ['פילאטיס מזרן - נשים', 'Mat Pilates', 'PILATES MAT', 'GYM', 'Barre נשים בלבד']) {
    assert.equal(context.isPilates(name), false, name);
  }
});

test('pilates schedule rows open the selected class and preserve trial attribution on mobile and desktop', () => {
  const html = read('pilates.html');
  const code = html.slice(html.indexOf('  function getName(s)'), html.indexOf('  function getWeekDates()'));
  const base = 'https://bp4jsudd1589999012.web.arboxapp.com/group?lang=he&location=18259&referrer=PLUGIN&filters=%7B%22trial%22%3A%22trial%22%7D&utm_source=google';
  const element = () => ({ children: [], style: {}, attrs: {},
    get firstChild() { return this.children[0]; },
    appendChild(child) { this.children.push(child); },
    removeChild(child) { this.children.splice(this.children.indexOf(child), 1); },
    setAttribute(key, value) { this.attrs[key] = value; }
  });
  for (const mobile of [true, false]) {
    const list = element(), more = element();
    const context = { URL, showAll: false, currentItems: [],
      matchMedia: () => ({ matches: mobile }),
      document: { createElement: element, getElementById: () => more,
        querySelector: selector => selector === '.slist' ? list : { href: base } }
    };
    vm.createContext(context); vm.runInContext(code, context);
    context.renderItems([
      { schedule_id: 54133329, session_name: 'פילאטיס מכשירים', start_time: '17:00' },
      { schedule_id: 54131653, session_name: 'פ. מכשירים - נשים בלבד', start_time: '18:00' },
      { session_name: 'פילאטיס מכשירים', start_time: '19:00' }
    ]);
    const links = list.children.map(row => row.children[2]);
    assert.deepEqual(links.map(link => new URL(link.href).pathname), ['/group/trial/54133329', '/group/trial/54131653', '/group']);
    for (const link of links) {
      const url = new URL(link.href);
      assert.equal(url.search, new URL(base).search, 'trial and attribution parameters changed');
      assert.equal(link.attrs['data-event'], 'schedule_intro_click');
      assert.equal(link.target, mobile ? undefined : '_blank');
    }
  }
});

function futureScheduleHarness(instant, file = 'pilates.html') {
  const html = read(file);
  let clock = Date.parse(instant);
  class ClockDate extends Date {
    constructor(...args) { super(...(args.length ? args : [clock])); }
  }
  const requests = [], rendered = [], errors = [], dateLabel = {}, more = {};
  const list = { appendChild() {}, removeChild() {} };
  const context = { Date: ClockDate, Intl, cache: {}, selectedIdx: 0, selectedDate: '', requestId: 0, showAll: false,
    document: { getElementById: id => /scheduleDate$/.test(id) ? dateLabel : /slist$/.test(id) ? list : more },
    mkEl() { return {}; },
    renderSkeleton() {}, renderUnavailable() { errors.push(true); },
    renderItems(items, message) { rendered.push({ ids: Array.from(items, s => s.schedule_id), message }); },
    getName: s => s.session_name, isPilates: name => name === 'פילאטיס מכשירים',
    isGym: name => name === 'GYM', isBarre: name => name === 'Barre',
    fetch(url) { return new Promise((resolve, reject) => requests.push({ url, resolve, reject })); }
  };
  vm.createContext(context);
  vm.runInContext(html.slice(html.indexOf('  function getWeekDates()'), html.indexOf('  var tabs=document.querySelectorAll', html.indexOf('  function getWeekDates()'))), context);
  vm.runInContext(html.slice(html.indexOf('  function refreshSelectedDay()'), html.indexOf('  setInterval(refreshSelectedDay')), context);
  return { context, requests, rendered, errors, dateLabel, setClock(value) { clock = Date.parse(value); } };
}

for (const [file, name] of [['gym-women.html', 'GYM'], ['barre.html', 'Barre']]) {
  test(`${name} rolls weekdays forward and removes expired cached classes using Israel time`, () => {
    const h = futureScheduleHarness('2026-09-27T16:30:00Z', file), c = h.context;
    c.cache['2026-09-27'] = [{ schedule_id: 1, start_time: '19:30' }, { schedule_id: 2, start_time: '20:00' }];
    c.loadDay(0);
    assert.deepEqual(h.rendered.at(-1).ids, [2]);
    assert.match(h.dateLabel.textContent, /27\.9/);
    h.setClock('2026-09-27T17:00:00Z'); c.refreshSelectedDay();
    assert.deepEqual(h.rendered.at(-1).ids, []);
    assert.match(h.rendered.at(-1).message, /אין עוד שיעורי/);
    h.setClock('2026-09-27T21:01:00Z'); c.refreshSelectedDay();
    assert.equal(c.selectedDate, '2026-10-04');
    assert.equal(h.requests.at(-1).url, '/api/schedule?date=2026-10-04');
    h.setClock('2026-10-25T01:30:00Z');
    assert.equal(c.getIsraelNow().minute, 210);
    h.setClock('2026-09-26T09:00:00Z');
    assert.equal(c.getWeekDates()[0], '2026-09-27');
  });
  test(`${name} ignores late results and distinguishes an API failure from an empty day`, async () => {
    const h = futureScheduleHarness('2026-09-27T16:30:00Z', file), c = h.context;
    c.loadDay(0); c.loadDay(1);
    h.requests[1].resolve({ ok: true, json: async () => [{ schedule_id: 2, session_name: name, start_time: '08:15' }] });
    await flush();
    assert.deepEqual(h.rendered.at(-1).ids, [2]);
    h.requests[0].reject(new Error('stale failure')); await flush();
    assert.equal(h.errors.length, 0);
    c.loadDay(2); c.loadDay(1);
    h.requests[2].resolve({ ok: true, json: async () => [{ schedule_id: 3, session_name: name, start_time: '09:15' }] });
    await flush();
    assert.deepEqual(h.rendered.at(-1).ids, [2]);
    c.loadDay(3); h.requests.at(-1).reject(new Error('current failure')); await flush();
    assert.equal(h.errors.length, 1);
  });
}

test('Pilates dates use Israel time across midnight, Saturday and daylight saving changes', () => {
  for (const [instant, date, day, minute] of [
    ['2026-09-26T21:15:00Z', '2026-09-27', 0, 15],
    ['2026-09-26T09:00:00Z', '2026-09-26', 6, 720],
    ['2026-10-25T01:30:00Z', '2026-10-25', 0, 210],
    ['2026-03-27T00:30:00Z', '2026-03-27', 5, 210]
  ]) {
    const { context: c } = futureScheduleHarness(instant);
    assert.deepEqual(JSON.parse(JSON.stringify(c.getIsraelNow())), { date, day, minute });
    const dates = Array.from(c.getWeekDates());
    dates.forEach((value, index) => {
      assert.ok(value >= date);
      assert.equal(new Date(value + 'T12:00:00Z').getUTCDay(), index);
    });
    if (day === 6) { assert.equal(c.todayIdx, 0); assert.equal(dates[0], '2026-09-27'); }
  }
});

test('Pilates removes classes at their start time and refreshes cached rows and dates', () => {
  const h = futureScheduleHarness('2026-09-27T16:30:00Z'), c = h.context;
  const items = [{ schedule_id: 1, start_time: '07:15' }, { schedule_id: 2, start_time: '19:30' }, { schedule_id: 3, start_time: '20:00' }];
  assert.deepEqual(Array.from(c.futureItems(items, '2026-09-27', c.getIsraelNow()), s => s.schedule_id), [3]);
  assert.equal(c.futureItems(items, '2026-09-26', c.getIsraelNow()).length, 0);
  assert.equal(c.futureItems(items, '2026-09-28', c.getIsraelNow()).length, 3);
  c.cache['2026-09-27'] = items; c.loadDay(0);
  assert.deepEqual(h.rendered.at(-1).ids, [3]);
  h.setClock('2026-09-27T17:00:00Z'); c.refreshSelectedDay();
  assert.deepEqual(h.rendered.at(-1).ids, []);
  assert.match(h.rendered.at(-1).message, /אין עוד שיעורי פילאטיס היום/);
  h.setClock('2026-09-27T21:01:00Z'); c.refreshSelectedDay();
  assert.equal(c.selectedDate, '2026-10-04');
  assert.equal(h.requests.at(-1).url, '/api/schedule?date=2026-10-04');
});

test('late Pilates responses and errors cannot overwrite a newly selected day', async () => {
  const h = futureScheduleHarness('2026-09-27T16:30:00Z'), c = h.context;
  c.loadDay(0); c.loadDay(1);
  h.requests[1].resolve({ ok: true, json: async () => [{ schedule_id: 2, session_name: 'פילאטיס מכשירים', start_time: '08:15' }] });
  await flush();
  assert.deepEqual(h.rendered.at(-1).ids, [2]);
  h.requests[0].reject(new Error('old request failed')); await flush();
  assert.equal(h.errors.length, 0);
  c.loadDay(2); c.loadDay(1);
  h.requests[2].resolve({ ok: true, json: async () => [{ schedule_id: 3, session_name: 'פילאטיס מכשירים', start_time: '09:15' }] });
  await flush();
  assert.deepEqual(h.rendered.at(-1).ids, [2]);
  c.loadDay(3); h.requests.at(-1).reject(new Error('current request failed')); await flush();
  assert.equal(h.errors.length, 1, 'a current API failure must remain distinct from an empty day');
});

class Target {
  constructor() { this.listeners = new Map(); this.style = {}; this.value = ''; this.disabled = false; this.classList = { toggle() {} }; }
  addEventListener(type, fn, options) {
    const list = this.listeners.get(type) || [];
    list.push({ fn, once: options?.once }); this.listeners.set(type, list);
  }
  dispatchEvent(event) {
    for (const handler of [...(this.listeners.get(event.type) || [])]) {
      if (handler.once) this.listeners.set(event.type, this.listeners.get(event.type).filter(h => h !== handler));
      handler.fn.call(this, event);
    }
  }
  focus() { this.focused = true; }
}

function formHarness(fetchResult) {
  const document = new Target(), events = [], requests = [];
  const elements = Object.fromEntries(['leadForm', 'leadName', 'leadPhone', 'leadHp', 'leadErr'].map(id => [id, new Target()]));
  const button = new Target();
  elements.leadForm.querySelector = () => button;
  const context = { document, $: id => elements[id.slice(1)], STEPS_REFERRAL: {},
    location: { href: 'https://stepsnetanya.co.il/' },
    crypto: { randomUUID: () => 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa' },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    gtag: (...args) => events.push(['ga', ...args]), fbq: (...args) => events.push(['meta', ...args]),
    oaiq: (...args) => events.push(['oai', ...args]),
    CustomEvent: class { constructor(type) { this.type = type; } },
    fetch: (...args) => { requests.push(args); return fetchResult(); }
  };
  const formStart = home.indexOf('/* ── טופס לידים');
  vm.runInNewContext(home.slice(formStart, home.indexOf('/* ── עוגיות', formStart)), context);
  const trackingStart = home.indexOf('/* ── מדידת המרות');
  const tracking = home.slice(trackingStart, home.indexOf('</script>', trackingStart)).trim().replace(/\}\)\(\);$/, '');
  vm.runInNewContext(tracking, context);
  return { elements, button, document, events, requests,
    submit(name = 'בודקת מקומית', phone = '0521234567') {
      elements.leadName.value = name; elements.leadPhone.value = phone;
      elements.leadForm.dispatchEvent({ type: 'submit', preventDefault() {} });
    }
  };
}
const successfulResponse = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
const leads = h => h.events.filter(e => e[0] === 'meta' && e[1] === 'track' && e[2] === 'Lead');
test('form retry carries the same inquiry reference and a page, without putting contact details in analytics', async () => {
  const h = formHarness(() => Promise.reject(new Error('network')));
  h.submit(); await flush(); h.submit(); await flush();
  const bodies = h.requests.map(r => JSON.parse(r[1].body));
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].inquiry_id, 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa');
  assert.equal(bodies[1].inquiry_id, bodies[0].inquiry_id);
  assert.equal(bodies[0].page, '/'); assert.equal(leads(h).length,0);
});
// ה-SDK של OpenAI מקבל רשימה סגורה של שמות, ולכל שם סוג-נתונים אחד. שם או סוג
// שאינם ברשימה נזרקים בשקט (unsupported_event_name) — הדף נראה תקין והמדידה ריקה.
const conversions = h => h.events.filter(e => e[0] === 'oai' && e[1] === 'measure');

test('invalid fields never request CRM or emit successful lead events', async () => {
  const h = formHarness(successfulResponse);
  h.submit('', '0521234567'); h.submit('שם', '123'); h.submit('א'.repeat(41));
  await flush();
  assert.equal(h.requests.length, 0); assert.equal(h.events.length, 0);
});

test('navigation clicks remain interest events, not saved leads', () => {
  const h = formHarness(successfulResponse);
  h.document.dispatchEvent({ type: 'click', target: { closest: () => ({
    getAttribute: () => 'trial-cta arbox-open', textContent: 'אימון היכרות', href: 'https://example.invalid/'
  }) } });
  assert.ok(h.events.some(e => e[2] === 'cta_trial_click'));
  assert.equal(leads(h).length, 0);
  assert.equal(conversions(h).length, 0, 'a navigation click was measured as an OpenAI conversion');
  assert.equal(h.requests.length, 0);
});

test('a saved lead emits exactly once, after server success, with no name or phone', async () => {
  let resolve;
  const h = formHarness(() => new Promise(r => { resolve = r; }));
  h.submit(); h.submit();
  assert.equal(h.requests.length, 1); assert.equal(leads(h).length, 0);
  resolve({ ok: true, json: () => Promise.resolve({ ok: true }) });
  await flush();
  assert.equal(leads(h).length, 1);
  assert.equal(h.events.filter(e => e[0] === 'ga' && e[2] === 'lead_form_submit').length, 1);
  // הערכים נוצרים בתוך vm ולכן נבדקים כ-JSON ולא בהשוואת-פרוטוטיפ.
  assert.equal(JSON.stringify(conversions(h)),
    JSON.stringify([['oai', 'measure', 'lead_created', { type: 'customer_action' }]]),
    'the saved lead did not reach OpenAI Ads exactly once under a documented event name');
  assert.equal(h.elements.leadForm.style.display, 'none');
  assert.doesNotMatch(JSON.stringify(h.events), /בודקת|0521234567/);
  h.submit(); h.document.dispatchEvent({ type: 'steps:lead-saved' });
  assert.equal(h.requests.length, 1); assert.equal(leads(h).length, 1);
  assert.equal(conversions(h).length, 1, 'a second submit counted the same lead twice in OpenAI Ads');
});

for (const [name, response] of [
  ['server rejection', () => Promise.resolve({ ok: false, status: 502 })],
  ['network failure', () => Promise.reject(new Error('offline'))],
  ['unexpected success body', () => Promise.resolve({ ok: true, json: () => Promise.resolve({}) })]
]) test(name + ' keeps the form retryable without a lead event', async () => {
  const h = formHarness(response); h.submit(); await flush();
  assert.equal(leads(h).length, 0); assert.equal(conversions(h).length, 0);
  assert.equal(h.button.disabled, false);
  assert.match(h.elements.leadErr.textContent, /נסי שוב/);
});

test('the honeypot response is not counted as a customer lead', async () => {
  const h = formHarness(successfulResponse); h.elements.leadHp.value = 'bot';
  h.submit(); await flush(); assert.equal(leads(h).length, 0);
  assert.equal(conversions(h).length, 0, 'a bot submission was measured as an OpenAI conversion');
});

test('children and teens are selectable separately, including teen reformer sessions', () => {
  const start = home.indexOf('function roomOf('), end = home.indexOf('function roomLabel', start);
  const context = {}; vm.runInNewContext(home.slice(start, end), context);
  for (const name of ['STEPS KIDS (12-15)', 'פילאטיס נערות', 'כושר לנוער', 'TEENS']) assert.equal(context.roomOf(name), 'KIDS');
  for (const [name, room] of [['פילאטיס מכשירים','REF'], ['פילאטיס מזרן','MOVE'], ['Barre נשים בלבד','MOVE'], ['Endurance','GYM'], ['אימון כוח חדש','GYM']]) assert.equal(context.roomOf(name), room);
});

test('the adult gym schedule excludes youth strength sessions', () => {
  const source = read('gym-women.html');
  const start = source.indexOf('function isGym('), end = source.indexOf('function mkEl', start);
  const context = {}; vm.runInNewContext(source.slice(start, end), context);
  for (const name of ['STEPS KIDS (12-15)', 'GYM KIDS', 'Teens Endurance', 'אימון כוח לנערות', 'כוח לנערים', 'אימון ילדים']) assert.equal(context.isGym(name), false, name);
  for (const name of ['GYM נשים בלבד', 'Endurance', 'BOOTCAMP', 'אימון כוח']) assert.equal(context.isGym(name), true, name);
});

test('marketing pages retain valid scripts, structured data and reachable local fragments', () => {
  const pages = [...read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(m => new URL(m[1]).pathname.slice(1) || 'index.html');
  for (const page of pages) {
    const html = read(page);
    for (const [,attrs,body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
      if (/application\/ld\+json/.test(attrs)) JSON.parse(body);
      else if (!/\bsrc=/.test(attrs) && body.trim()) new vm.Script(body, { filename: page });
    }
    for (const [,href] of html.matchAll(/href="([^"#]*#[^"]+)"/g)) {
      const url = new URL(href.replaceAll('&amp;', '&'), 'https://stepsnetanya.co.il/'+page);
      if (url.hostname !== 'stepsnetanya.co.il' || url.hash === '#') continue;
      const target = url.pathname.slice(1) || 'index.html';
      assert.ok(read(target).includes('id="'+decodeURIComponent(url.hash.slice(1))+'"'), page+' has missing target '+href);
    }
  }
});

test('click tracking across service pages and guides does not use standard Meta Lead', () => {
  for (const file of ['gym-women.html', 'pilates.html', 'barre.html', 'nutrition.html', 'content.js', 'kids.html']) {
    const source = read(file);
    assert.doesNotMatch(source, /fbq\(['"]track['"],\s*['"]Lead['"]/i, file);
  }
});

test('nutrition contact clicks record interest without becoming training trials or leads', () => {
  const html = read('nutrition.html');
  const links = [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)]
    .filter(([, attrs]) => /data-track=/.test(attrs))
    .map(([, attrs, text]) => ({
      href: attrs.match(/href="([^"]+)"/)[1],
      textContent: text.replace(/<[^>]*>/g, ''),
      getAttribute: () => attrs.match(/data-track="([^"]+)"/)[1],
      addEventListener(type, handler) { this[type] = handler; }
    }));
  const tracking = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)]
    .map(([, code]) => code).find(code => code.includes('// Conversion tracking'));
  const events = [];
  vm.runInNewContext(tracking, {
    location: { href: 'https://stepsnetanya.co.il/nutrition.html' },
    document: { querySelectorAll: () => links },
    gtag: (...args) => events.push(args), fbq: (...args) => events.push(args)
  });
  assert.ok(links.length > 0);
  for (const link of links) {
    events.length = 0;
    link.click();
    assert.deepEqual(events.map(args => args.slice(0, 2)), [
      ['event', 'whatsapp_click'], ['trackCustom', 'whatsapp_click']
    ]);
  }
});

test('new local landing CTAs emit interest events through the shared controller without emitting leads', () => {
  for (const page of ['pilates-ramat-poleg.html', 'yoga-barre-netanya.html']) {
    const calls = [];
    const links = [...read(page).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(([, attrs, text]) => {
      const href = attrs.match(/href="([^"]+)"/)?.[1] || '';
      const tracking = attrs.match(/data-track="([^"]+)"/)?.[1] || '';
      return { href, tracking, textContent: text.replace(/<[^>]*>/g, ''),
        getAttribute: name => name === 'data-track' ? tracking : href,
        addEventListener(type, fn) { this[type] = fn; } };
    }).filter(link => /web\.arboxapp\.com\/|https:\/\/wa\.me\//i.test(link.href));
    assert.ok(links.length, page + ' must retain contact paths');
    for (const link of links) assert.ok(link.tracking, page + ' unmeasured CTA: ' + link.href);
    vm.runInNewContext(read('content.js'), {
      window: {}, location: { href: 'https://stepsnetanya.co.il/' + page },
      localStorage: { getItem: () => null }, addEventListener() {},
      document: { getElementById: () => null, addEventListener() {},
        querySelectorAll: selector => selector === '[data-track]' ? links : [] },
      gtag: (...args) => calls.push(args), fbq: (...args) => calls.push(args)
    });
    for (const link of links) {
      const start = calls.length;
      link.click();
      const events = calls.slice(start);
      const expected = /arboxapp/.test(link.href) ? 'arbox_open' : 'whatsapp_click';
      assert.equal(events.filter(args => args[0] === 'event' && args[1] === expected).length, 1, page);
      assert.equal(events.filter(args => args[0] === 'trackCustom' && args[1] === expected).length, 1, page);
      assert.ok(events.every(args => args[1] !== 'Lead' && args[1] !== 'lead_form_submit'), page + ' interest became a lead');
    }
  }
});

function healthClubOf(html) {
  for (const [,attrs,body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (!/application\/ld\+json/.test(attrs)) continue;
    const data = JSON.parse(body);
    for (const node of Array.isArray(data['@graph']) ? data['@graph'] : [data]) {
      if ([].concat(node['@type'] || []).includes('HealthClub')) return node;
    }
  }
  return null;
}
const sitePages = () => [...read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(m => new URL(m[1]).pathname.slice(1) || 'index.html');

test('every page shares one HealthClub identity block (@id, address, phone, hours, priceRange) with index.html', (t) => {
  const home = healthClubOf(read('index.html'));
  assert.ok(home && home['@id'], 'index.html must carry the canonical HealthClub @id');
  assert.match(home.address.postalCode ?? '', /^\d{7}$/, 'the canonical address must carry a seven-digit postal code');
  assert.ok(home.address.addressRegion, 'the canonical address must name its region');
  for (const page of sitePages()) {
    if (page === 'index.html') continue;
    const club = healthClubOf(read(page));
    if (page === 'accessibility.html' || page === 'privacy.html') continue; // legal pages carry no business schema
    assert.ok(club && club['@id'], page + ' must carry the HealthClub identity block');
    assert.equal(club['@id'], home['@id'], page + ' @id');
    assert.deepEqual(club.address, home.address, page + ' address');
    assert.equal(club.telephone, home.telephone, page + ' telephone');
    assert.deepEqual(club.openingHoursSpecification, home.openingHoursSpecification, page + ' hours');
    assert.equal(club.priceRange, home.priceRange, page + ' priceRange');
    assert.equal(club.hasMap, home.hasMap, page + ' map');
  }
});

function schemaNodes(html) {
  const nodes = [];
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    if (value['@type']) nodes.push(value);
    Object.values(value).forEach(visit);
  };
  for (const [, json] of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    visit(JSON.parse(json));
  }
  return nodes;
}

test('homepage catalog connects visible service links to the business and existing service identities', () => {
  const club = healthClubOf(home);
  const body = home.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const ids = new Set();
  for (const offer of club.hasOfferCatalog.itemListElement) {
    const service = offer.itemOffered;
    assert.equal(service.provider['@id'], club['@id'], service.name + ' provider');
    assert.equal(service.url, offer.url, service.name + ' destination');
    assert.ok(service['@id'] && !ids.has(service['@id']), service.name + ' unique identity');
    ids.add(service['@id']);
    const url = new URL(service.url);
    const links = [...body.matchAll(/href="([^"]+)"/g)].map(([, href]) =>
      new URL(href.replaceAll('&amp;', '&'), 'https://stepsnetanya.co.il/').href);
    if (url.pathname !== '/') assert.ok(links.includes(service.url),
      service.name + ' must link to content visitors can reach');
    const target = read(url.pathname.slice(1) || 'index.html');
    if (url.hash) assert.ok(target.includes('id="' + url.hash.slice(1) + '"'), service.name + ' visible section');
    // A JSON-LD entity @id need not be an HTML anchor. Where the destination
    // already defines a Service, reuse its identity instead of creating a duplicate.
    const definitions = schemaNodes(target).filter(node => node['@type'] === 'Service' && node['@id']);
    if (definitions.length) assert.ok(definitions.some(node => node['@id'] === service['@id']),
      service.name + ' must reuse its destination Service identity');
  }
});

test('business schema omits self-serving ratings while keeping visible Google reviews', () => {
  for (const page of sitePages()) {
    const html = read(page), club = healthClubOf(html);
    if (club) assert.equal(club.aggregateRating, undefined, page + ' self-serving rating');
  }
  for (const page of ['index.html', 'gym-women.html', 'pilates.html', 'barre.html']) {
    const visible = read(page).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    assert.match(visible, /4\.9/, page + ' visible rating retained');
    assert.match(visible, /ביקורת בגוגל/, page + ' visible reviews retained');
  }
});

test('service entities do not use the CreativeWork-only dateModified property', () => {
  for (const page of sitePages()) {
    for (const node of schemaNodes(read(page)).filter(node => node['@type'] === 'Service')) {
      assert.equal(node.dateModified, undefined, page + ': dateModified is not a Service property');
    }
  }
});

test('priced offers match visible ILS prices including VAT without claiming live class availability', () => {
  let checked = 0;
  for (const page of sitePages()) {
    const html = read(page);
    const visible = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<[^>]+>/g, ' ').replace(/,(?=\d{3})/g, '');
    const prices = new Set((visible.match(/\d+/g) || []));
    for (const offer of schemaNodes(html).filter(node => node['@type'] === 'Offer' && node.price != null)) {
      checked++;
      assert.ok(prices.has(String(offer.price)), page + ' marks up a price the reader cannot find');
      assert.equal(offer.priceCurrency, 'ILS', page + ' currency');
      assert.equal(offer.priceSpecification?.price, offer.price, page + ' conflicting price specification');
      assert.equal(offer.priceSpecification?.valueAddedTaxIncluded, true, page + ' VAT');
      assert.equal(offer.availability, undefined, page + ' class availability must come from Arbox');
    }
  }
  assert.ok(checked >= 25, 'priced service offers disappeared');
});

test('the footer directions link names the same Google place the schema claims', () => {
  const source = read('index.html');
  const claimed = source.match(/place_id:([A-Za-z0-9_-]+)/);
  assert.ok(claimed, 'index.html must claim a verified Google place in sameAs');
  assert.equal(new URL(healthClubOf(source).hasMap).searchParams.get('q'), 'place_id:' + claimed[1]);
  const link = source.match(/href="(https:\/\/www\.google\.com\/maps\/search\/[^"]+)"/);
  assert.ok(link, 'the footer must offer directions through a maps search link');
  assert.ok(link[1].includes('query_place_id=' + claimed[1]),
    'the directions link must point at the same place the schema verifies, not a text search');
});

test('barre.html H1 reads as one phrase once its own session lands it', (t) => {
  const source = read('barre.html');
  const h1 = source.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  const text = h1[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim();
  assert.equal(text, 'אימון בר בנתניה');
});

test('every wa.me link across the site is attributable to the website', () => {
  for (const page of sitePages()) {
    const html = read(page);
    for (const [,text] of html.matchAll(/https:\/\/wa\.me\/972527927575\?text=([^"'&]+)/g)) {
      const decoded = decodeURIComponent(text.replace(/\+/g, '%20'));
      assert.match(decoded, /הגעתי מהאתר/, page + ': ' + decoded);
    }
  }
});

test('the published review count is the same number everywhere it appears', () => {
  const counts = new Set();
  for (const page of sitePages()) {
    for (const [,n] of read(page).matchAll(/(\d+)\s*ביקורות/g)) counts.add(n);
  }
  assert.ok(counts.size <= 1, 'inconsistent review counts across pages: ' + [...counts].join(', '));
});

// A new guide used to reach Google through two pages only: the cluster it belonged to
// linked it and nothing else did. One shared list, asserted here, is what keeps that from
// happening again the next time a cluster ships.
const footerGuides = html => {
  const block = html.match(/מדריכים<\/(?:div|p)>([\s\S]*?)<\/(?:ul|nav)>/);
  return block && [...block[1].matchAll(/href="([^"]+\.html)"/g)].map(m => {
    const url = new URL(m[1], 'https://stepsnetanya.co.il/');
    return url.origin === 'https://stepsnetanya.co.il' ? url.pathname.slice(1) : url.href;
  });
};

test('every page that lists guides in its footer lists the same ones, and they all exist', () => {
  const pages = sitePages();
  const expected = footerGuides(read('index.html'));
  assert.ok(expected && expected.length, 'index.html must carry the canonical guide list');
  for (const guide of expected) {
    assert.ok(pages.includes(guide), 'footer links ' + guide + ', which is not in sitemap.xml');
  }
  for (const page of pages) {
    const links = footerGuides(read(page));
    if (!links) continue; // kids.html and the legal pages carry a short footer by design
    assert.deepEqual(links, expected, page + ' footer guide list has drifted from index.html');
  }
});

// Readers without JavaScript still need a useful path to the schedule. The
// homepage's manually copied daily counts drifted from Arbox, so it offers
// contact recovery instead. Service pages retain their existing weekly tables.
test('schedule pages retain useful raw HTML without a copied homepage timetable', () => {
  for (const page of sitePages()) {
    const html = read(page);
    if (!html.includes('/api/schedule')) continue;
    const visible = html.replace(/<script[\s\S]*?<\/script>/gi, ' ');
    if (page === 'index.html') {
      const fallback = visible.split('<div id="rows"')[1]?.split('<button class="board__more"')[0];
      assert.ok(fallback, 'homepage schedule fallback is missing');
      assert.match(fallback, /אמנון ותמר 6/);
      assert.match(fallback, /ARBOX/);
      assert.doesNotMatch(fallback, /\d+\s+שיעורים|\b\d{1,2}:\d{2}\b|עודכן לאחרונה/,
        'homepage must not publish manually copied class counts, times or update dates');
      const recovery = fallback.match(/href="(https:\/\/wa\.me\/[^\"]+)"/);
      assert.ok(recovery, 'readers without a loaded schedule need a contact link');
      const url = new URL(recovery[1]);
      assert.equal(url.pathname, '/972527927575');
      assert.match(url.searchParams.get('text'), /מערכת השעות/);
      assert.match(url.searchParams.get('text'), /הגעתי מהאתר/);
      continue;
    }
    // Opening hours (footer, schema, contact block) alone reach ~10 matches, so a
    // count threshold barely above that would pass on a page carrying no schedule.
    // Anchor on the schedule itself: it has to name every weekday.
    // 14, not 18, since 30/12/2026: barre.html really holds 16 class times a week now (checked against the live
    // Arbox schedule for three weeks), after the teen barre class and two stale hours came off the page.
    for (const day of ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי']) {
      assert.ok(visible.includes(day),
        page + ' calls /api/schedule but its server-rendered HTML never names ' + day);
    }
    const times = visible.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/g) || [];
    assert.ok(times.length >= 14,
      page + ' calls /api/schedule but its server-rendered HTML holds only ' +
      times.length + ' times — an AI crawler sees an empty schedule');
    assert.match(visible, /עודכן לאחרונה/,
      page + ' publishes a schedule with no visible freshness date');
  }
});

// A page that tells the reader one author and tells Google another is worse than
// naming no author at all. This shipped on 18/09: the visible byline was switched
// to a person while the Article schema still said Organization, because the
// replacement matched a JSON.stringify form rather than the raw file text — and
// nothing caught it until the live page was read back.
test('the visible byline and the schema author name the same person', () => {
  for (const page of sitePages()) {
    const html = read(page);
    const byline = html.match(/<p class="byline"[^>]*>([\s\S]*?)<\/p>/);
    if (!byline) continue;
    const shown = byline[1].replace(/<[^>]+>/g, '');
    const person = shown.match(/נכתב על ידי ([^·,]+)/);
    if (!person) continue;                       // a byline that names no author
    const name = person[1].trim();
    for (const block of html.matchAll(/<script[^>]*ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      const parsed = JSON.parse(block[1]);
      const nodes = parsed['@graph'] || (Array.isArray(parsed) ? parsed : [parsed]);
      for (const node of nodes) {
        if (node['@type'] !== 'Article') continue;
        assert.equal(node.author?.['@type'], 'Person',
          page + ' shows a named author but its Article schema credits ' +
          node.author?.['@type']);
        assert.ok(name.startsWith(node.author.name),
          page + ' byline says "' + name + '" but schema says "' + node.author.name + '"');
      }
    }
  }
});

// lastmod is how Google decides when a page is worth re-crawling. On 19/09 every
// one of the 18 entries was stale — some by a month — while the pages themselves
// displayed a much newer "עודכן" date, so the work shipped that week had no signal
// telling Google to come back for it. The invariant is coherence: the sitemap may
// not claim a page is older than the page claims about itself.
const hebrewDate = html => {
  const iso = html.match(/<time datetime="(\d{4}-\d{2}-\d{2})"/);
  if (iso) return iso[1];
  const dmy = html.match(/עודכן[^<]*?(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (!dmy) return null;
  const [, d, m, y] = dmy;
  return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
};

test('sitemap lastmod is never older than the date the page shows the reader', () => {
  const xml = read('sitemap.xml');
  const entries = [...xml.matchAll(
    /<loc>https:\/\/stepsnetanya\.co\.il\/([^<]*)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/g)];
  assert.ok(entries.length >= 16, 'sitemap lost entries: ' + entries.length);
  for (const [, path, lastmod] of entries) {
    const file = path === '' ? 'index.html' : path;
    const shown = hebrewDate(read(file));
    if (!shown) continue;                       // page displays no date of its own
    assert.ok(lastmod >= shown,
      file + ' shows "' + shown + '" but sitemap lastmod says ' + lastmod +
      ' — Google is told the page is older than the page says it is');
  }
});

// The six cluster pages shipped pointing at their parent's share image, so a link
// to gym-menopause.html looked exactly like a link to gym-women.html in WhatsApp
// and on Facebook. Each page now carries its own card; the invariant that keeps it
// that way is uniqueness, not a list of filenames.
test('every page links a share image that exists, fits the budget, and is its own', () => {
  const seen = new Map();
  for (const page of sitePages()) {
    const html = read(page);
    const og = html.match(/<meta property="og:image" content="([^"]+)"/);
    if (!og) continue;                          // legal pages ship no card
    const twitter = html.match(/<meta name="twitter:image" content="([^"]+)"/);
    assert.equal(twitter?.[1], og[1], page + ' names a different image to Twitter');

    const file = og[1].replace('https://stepsnetanya.co.il/', '');
    assert.ok(fs.existsSync(root + file), page + ' points at a missing image: ' + file);
    const kb = fs.statSync(root + file).size / 1024;
    assert.ok(kb <= 150, file + ' is ' + kb.toFixed(0) + 'KB, over the 150KB budget');

    assert.ok(!seen.has(file),
      page + ' shares its share image with ' + seen.get(file) + ' — both links preview the same card');
    seen.set(file, page);
  }
  assert.ok(seen.size >= 16, 'pages lost their share images: ' + seen.size);
});

// Headings use <br> to control where the line wraps. A browser renders that as a
// break, but a parser that reads the text without rendering it concatenates the
// two sides: "איך נראה שיעור בר<br>מהרגע שנכנסת" came out as "שיעור ברמהרגע".
// AI crawlers do not render, so the heading they read was a non-word. A single
// space before the <br> costs nothing on screen and keeps the text readable.
test('no heading glues two words together where it breaks the line', () => {
  let checked = 0;
  for (const page of sitePages()) {
    const html = read(page);
    for (const [, , inner] of html.matchAll(/<(h[1-3])\b[^>]*>([\s\S]*?)<\/\1>/g).map(m => [m[0], m[1], m[2]])) {
      if (!/<br\s*\/?>/i.test(inner)) continue;
      checked++;
      assert.ok(!/\S<br\s*\/?>/i.test(inner),
        page + ' has a heading with no space before its line break, so text extraction reads it as one word: ' +
        inner.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
    }
  }
  assert.ok(checked >= 30, 'headings lost their line breaks: ' + checked);
});

// Google's FAQPage rules require the answer in the markup to be the same content the
// reader sees on the page. The two copies drifted apart on 12 pages — in every case the
// JSON-LD said more than the visible answer, and three answers were never rendered at
// all. Same failure family as the author/schema mismatch of 2026-09-19: a second copy of
// the text that nothing compares against.
test('every FAQPage answer says exactly what the reader sees', () => {
  let checked = 0;
  for (const page of sitePages()) {
    const html = read(page);
    const schema = schemaFaq(html);
    if (!schema.length) continue;
    const visible = new Map(visibleFaq(html).map(p => [p.q, p.a]));
    for (const { q, a } of schema) {
      checked++;
      assert.ok(visible.has(q), page + ' declares a question to Google that is not on the page: ' + q);
      assert.equal(a, visible.get(q), page + ' — the answer Google is given differs from the visible one, for: ' + q);
    }
  }
  assert.ok(checked >= 130, 'pages lost their FAQ schema: ' + checked);
});

// RV2 מדד שכל עשרת המדריכים עונים בפרוזה בלבד: שניים מהם בלי טבלה בכלל, וכולם
// בלי וידאו ובלי משהו שאפשר ללחוץ עליו. מדריך הוא דף שנכתב כדי לענות על שאלה,
// וגוגל ומנועי ה-AI מצטטים דף שעונה ביותר מצורה אחת. הקבוצה נגזרת מפירורי הלחם
// (דף בעומק שלוש = מדריך בתוך אשכול) ולא מרשימת שמות, כדי שהאשכול הבא ייבדק גם הוא.
const clusterGuides = () => sitePages().filter(page => {
  const crumbs = read(page).match(/"@type":\s*"BreadcrumbList"[\s\S]*?<\/script>/);
  return crumbs && [...crumbs[0].matchAll(/"position":\s*(\d+)/g)].length === 3;
});

test('every cluster guide has a table, video and a schedule or link to a live timetable', () => {
  const guides = clusterGuides();
  assert.ok(guides.length >= 10, 'cluster guides disappeared from the sitemap: ' + guides.length);
  for (const page of guides) {
    const html = read(page);
    assert.ok(/<table class="cmp"/.test(html), page + ' carries no comparison table');

    const sources = [...html.matchAll(/<source src="([^"]+\.mp4)"/g)].map(m => m[1]);
    assert.ok(sources.length, page + ' carries no video');
    for (const src of sources) {
      assert.ok(fs.existsSync(root + src), page + ' points at a missing clip: ' + src);
    }
    const posters = [...html.matchAll(/<video[^>]*poster="([^"]+)"/g)].map(m => m[1]);
    assert.equal(posters.length, sources.length, page + ' has a video without a poster');
    for (const poster of posters) {
      assert.ok(fs.existsSync(root + poster), page + ' points at a missing poster: ' + poster);
    }
    // preload="none" משאיר את הקובץ על השרת עד שלוחצים; בלי זה כל מדריך נושא מגה-בייטים
    // שאף אחת לא ביקשה. controls במקום autoplay: לולאה שאי-אפשר לעצור היא כשל נגישות.
    for (const [tag] of html.matchAll(/<video[^>]*>/g)) {
      assert.ok(/preload="none"/.test(tag), page + ' ships a video that downloads before a click');
      assert.ok(/controls/.test(tag) && !/autoplay/.test(tag), page + ' ships a video that cannot be paused');
    }

    // בוחרת היום עובדת בלי JavaScript: רדיו מסומן ⇒ הפאנל שמתאים לו נראה. אם מספר
    // התוויות, הרדיו והפאנלים לא זהה — יום אחד לא ייפתח לעולם, וזה לא נראה ב-diff.
    // These guides link to their live timetable instead of publishing
    // a fixed timetable that can become stale.
    const liveTimetables = {'pilates-price.html': 'pilates.html#sched', 'pilates-beginners.html': 'pilates.html#sched', 'gym-beginners.html': 'gym-women.html#sched', 'barre-beginners.html': 'barre.html#sched'};
    if (liveTimetables[page]) {
      assert.ok(html.includes('href="' + liveTimetables[page] + '"'), page + ' must link to its live timetable');
      assert.doesNotMatch(html, /class="dpick-p"/);
      continue;
    }
    const radios = [...html.matchAll(/<input type="radio" name="dpick" id="(d\d)"( checked)?>/g)];
    assert.ok(radios.length >= 4, page + ' carries no day picker');
    const labels = [...html.matchAll(/<label for="(d\d)">/g)].map(m => m[1]);
    const panels = (html.match(/<div class="dpick-p">/g) || []).length;
    assert.deepEqual(labels, radios.map(m => m[1]), page + ' day picker labels do not match its radios');
    assert.equal(panels, radios.length, page + ' day picker has ' + panels + ' panels for ' + radios.length + ' days');
    assert.equal(radios.filter(m => m[2]).length, 1, page + ' day picker does not open on exactly one day');
    // ה-CSS מכיר d1..d6 בלבד; יום שביעי היה נשאר מוסתר לתמיד.
    assert.ok(radios.length <= 6, page + ' day picker has more days than the stylesheet can show');
  }
});

const pixel = `<script>!function(w,d,s,u){if(w.oaiq)return;var q=function(){q.q.push(arguments)};q.q=[];w.oaiq=q;var j=d.createElement(s);j.async=1;j.src=u;var f=d.getElementsByTagName(s)[0];f.parentNode.insertBefore(j,f)}(window,document,"script","https://bzrcdn.openai.com/sdk/oaiq.min.js");oaiq("consent", function(){try{return localStorage.getItem('steps-consent')==='granted'}catch(e){return false}}());oaiq("init",{pixelId:"B5T2RjYyoPNLhM1naM9xVT"});</script>`;
// הפיקסל יושב ב-18 דפים בלי build שמזריק head משותף, ולכן דף שנוסף מחר יישכח
// והדבקה כפולה תספור כל ביקור פעמיים — שתי תקלות שנראות תקין בדפדפן. הרשימה
// נגזרת מהסייטמאפ, והקוד מושווה תו-בתו לשורה האחת שכל דף אמור לשאת.
test('the OpenAI pixel ships once per page, unmodified, after the environment guard', () => {
  assert.ok(pixel.indexOf('oaiq("consent"') < pixel.indexOf('oaiq("init"'),
    'consent must be decided before init, or the SDK starts out allowed to measure');
  const count = (haystack, needle) => haystack.split(needle).length - 1;
  for (const page of sitePages()) {
    const html = read(page);
    assert.equal(count(html, pixel), 1, page + ' does not carry exactly one unmodified OpenAI pixel');
    // Environment guard must run first so previews cannot initialize pixels.
    const guard = html.match(/<script src="tracking\.js"(?: data-ga)?><\/script>|<script data-ga data-tracking-inline>[\s\S]*?<\/script>/)?.[0];
    assert.ok(guard, page + ' lacks the measurement environment guard');
    assert.equal(html.indexOf('<script'), html.indexOf(guard), page + ' runs a script before the environment guard');
    assert.ok(html.indexOf(guard) < html.indexOf(pixel), page + ' initializes the pixel before the guard');
  }
});

test('the inline home bootstrap preserves consent, attribution and preview isolation', () => {
  const inline = home.match(/<script data-ga data-tracking-inline>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(inline, 'the home bootstrap must execute before the other pixels');
  assert.equal(inline.replace(/\r\n/g, '\n').trim(), read('tracking.js').replace(/\r\n/g, '\n').trim(),
    'resync the inline bootstrap after changing tracking.js');
  assert.doesNotMatch(home, /<script[^>]+src="tracking\.js"/);
  for (const hostname of ['stepsnetanya.co.il', 'localhost', 'steps-site-preview.vercel.app']) {
    for (const consent of [null, 'denied', 'granted']) {
      const storage = new Map(consent ? [['steps-consent', consent]] : []), appended = [], listeners = {};
      const window = { location: { protocol: 'https:', hostname, pathname: '/', search: '' },
        localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key,value) => storage.set(key,value) } };
      const document = { currentScript: { hasAttribute: attr => attr === 'data-ga' },
        referrer: 'https://www.google.com/search?q=private-query',
        addEventListener: (type,fn) => { listeners[type] = fn; },
        createElement: () => ({}), head: { appendChild: script => appended.push(script) } };
      vm.runInNewContext(inline, { window, document, URL, URLSearchParams });
      assert.equal(window.STEPS_TRACKING_ENABLED, hostname === 'stepsnetanya.co.il');
      if (hostname !== 'stepsnetanya.co.il') {
        assert.equal(appended.length, 0); assert.equal(storage.has('steps_ref'), false);
        for (const pixelFn of ['gtag', 'fbq', 'oaiq']) assert.equal(typeof window[pixelFn], 'function');
        continue;
      }
      assert.equal(appended.length, 1);
      assert.equal(appended[0].src, 'https://www.googletagmanager.com/gtag/js?id=G-5T22VE9YHT');
      assert.equal(appended[0].async, true);
      assert.equal(window.dataLayer[0][0], 'consent');
      assert.equal(window.dataLayer[0][2].analytics_storage, 'denied');
      assert.equal(window.dataLayer.at(-1)[1], 'G-5T22VE9YHT');
      assert.equal(storage.has('steps_ref'), consent === 'granted');
      const sameReferral = window.STEPS_REFERRAL;
      if (consent === null) {
        storage.set('steps-consent', 'granted');
        listeners.click({ target: { closest: () => true } });
        assert.equal(window.STEPS_REFERRAL, sameReferral, 'the form must retain the updated referral object');
      }
      if (consent !== 'denied') {
        assert.equal(sameReferral.ref, 'https://www.google.com/');
        assert.equal(sameReferral.ref_only, true);
        assert.doesNotMatch(storage.get('steps_ref'), /private-query|search\?q/);
      }
    }
  }
});

// ‏19/09/26, נמדד מקוד ה-SDK: oaiq("consent", false) קורא ל-se() שמוחק את עוגיית
// __oppref — מזהה ההקלקה שכל הייחוס תלוי בו. כשהשורה הזו רצה בכל טעינת דף, מי
// שנחתה ממודעה ואישרה איבדה את המזהה ברגע שעברה לדף הבא, ואירוע ההמרה בדף הבית
// יצא בלי ממה לייחס אותו. לכן ההסכמה בראש הדף נקבעת מהבחירה השמורה, ולא כבויה
// תמיד ומודלקת אחר כך. שורה שתחזיר "false" קבוע תיראה תקינה לגמרי בדפדפן.
test('the head decides consent from the stored choice instead of clearing it on every load', () => {
  for (const page of sitePages()) {
    const html = read(page);
    assert.ok(!/oaiq\("consent", false\)/.test(html),
      page + ' switches consent off on load, which deletes the __oppref click id');
    assert.ok(html.includes(`oaiq("consent", function(){try{return localStorage.getItem('steps-consent')==='granted'}catch(e){return false}}())`),
      page + ' does not seed consent from the stored choice');
  }
});

// כל הדלקת הסכמה באתר חייבת לבוא ממתן-הסכמה — משוחזרת מביקור קודם או מלחיצה
// עכשיו. שורה שנשתלה במקום אחר תדליק מדידה למי שלא אישרה, ובדפדפן זה נראה
// בדיוק אותו דבר. שישה דפים נושאים באנר; בשאר ההסכמה יכולה רק להשתחזר.
test('consent is only ever switched on by a stored or fresh approval', () => {
  const count = (haystack, needle) => haystack.split(needle).length - 1;
  const withBanner = ['index.html', 'barre.html', 'pilates.html', 'gym-women.html', 'nutrition.html', 'kids.html'];
  for (const page of sitePages()) {
    const html = read(page);
    const grants = withBanner.includes(page) ? 1 : 0;   // רק הלחיצה; השחזור עובר דרך הפונקציה שבראש
    assert.equal(count(html, 'oaiq("consent", true)'), grants, page + ' turns consent on somewhere unexpected');
    assert.equal(count(html, 'oaiq("init"'), 1, page + ' does not init the pixel exactly once');
    // debug מדפיס לקונסולה של כל מבקרת. הוסר 19/09/26 אחרי האימות החי.
    assert.ok(!html.includes('debug:'), page + ' still ships the pixel debug flag');
    if (!withBanner.includes(page)) continue;
    // בדפי הבאנר ההדלקה חייבת לשבת בתוך הפונקציה שרצה רק כשההסכמה ניתנת.
    const fn = html.indexOf('function initTracking(){') + 1 || html.indexOf('function init(){') + 1;
    assert.ok(fn, page + ' has a banner but no grant function');
    assert.ok(html.slice(fn - 1, fn + 200).includes('oaiq("consent", true)'), page + ' grants consent outside its consent function');
  }
});

// הבדיקה שלמעלה קוראת HTML בלבד, ולכן היא עיוורת לעשרת דפי האשכולות: הבאנר
// שלהם מחווט מ-content.js, וב-19/09/26 נמדד חי שלחיצה על "מסכימה" שם הדליקה
// את GA4 ואת מטא אבל לא את הפיקסל של OpenAI — הוא נשאר false עד הדף הבא.
// לכן: כל דף שנושא באנר חייב להגיע לפונקציית-הסכמה שמדליקה את שלושתם,
// בין אם היא בתוכו ובין אם היא בקובץ שהוא טוען.
test('every page that shows a banner reaches a grant that turns on all three trackers', () => {
  const shared = read('content.js');
  const count = (haystack, needle) => haystack.split(needle).length - 1;
  const grantIn = source => {
    const fn = source.indexOf('function initTracking(){') + 1 || source.indexOf('function init(){') + 1;
    return fn ? source.slice(fn - 1, fn + 1200) : '';
  };
  // ההדלקה ב-content.js יושבת בתוך פונקציית ההסכמה ולא בשום מקום אחר.
  assert.equal(count(shared, 'oaiq("consent", true)'), 1, 'content.js turns consent on somewhere unexpected');
  assert.ok(grantIn(shared).includes('oaiq("consent", true)'), 'content.js grants consent outside its consent function');

  let seen = 0;
  for (const page of sitePages()) {
    const html = read(page);
    if (!html.includes('id="cookie-banner"') && !html.includes("id='cookie-banner'") && !html.includes('id="cookie"')) continue;
    seen++;
    const grant = grantIn(html) || (html.includes('src="content.js"') ? grantIn(shared) : '');
    assert.ok(grant, page + ' shows a banner but never reaches a grant function');
    for (const tracker of ['oaiq("consent", true)', "gtag('consent','update'", "fbq('init'"]) {
      assert.ok(grant.includes(tracker), page + ' grants consent without turning on ' + tracker);
    }
    // כפתור onclick שמפנה לפונקציה שאינה קיימת נראה תקין לגמרי ואינו עושה דבר.
    const code = html + (html.includes('src="content.js"') ? shared : '');
    for (const [, fn] of html.matchAll(/onclick="(\w+)\(\)"/g)) {
      assert.ok(code.includes('function ' + fn) || code.includes(fn + '=function') || code.includes(fn + ' = function'),
        page + ' has a button calling ' + fn + '() but nothing defines it');
    }
  }
  assert.ok(seen >= 16, 'expected every landing and guide page to carry a banner, found ' + seen);
});

// הבדיקות למעלה קוראות טקסט. זו מריצה את קוד ההסכמה של דף הבית באמת, כי הדרך
// שבה זה נשבר בשקט היא סדר: הסכמה שנדלקת בטעינה למי שדחתה, או שלא נדלקת בלחיצה.
function consentHarness(stored) {
  const calls = [], store = new Map(stored === null ? [] : [['steps-consent', stored]]);
  const el = () => ({ dataset: {}, addEventListener(type, fn) { this[type] = fn; } });
  const nodes = { '#cookie': el(), '#ckOk': el(), '#ckNo': el(), '#ckReset': el() };
  const context = {
    $: id => nodes[id],
    oaiq: (...args) => calls.push(args),
    document: { body: { classList: { add() {}, remove() {} } },
      createElement: () => ({}), getElementsByTagName: () => [{ parentNode: { insertBefore() {} } }] },
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) },
    location: { reload() {} }
  };
  context.window = context;
  const start = read('index.html').indexOf('/* ── עוגיות ── */');
  assert.ok(start > 0, 'index.html no longer carries the cookie block this test drives');
  vm.runInNewContext(read('index.html').slice(start, read('index.html').indexOf('/* ── מדידת', start)), context);
  return { calls, nodes, granted: () => calls.filter(c => c[0] === 'consent' && c[1] === true).length };
}

test('a visitor who has not answered the banner never has consent switched on', () => {
  const h = consentHarness(null);
  assert.equal(h.granted(), 0, 'consent was granted before the visitor answered');
  assert.equal(h.nodes['#cookie'].dataset.open, 'true', 'the banner did not open for a visitor who never answered');
});

test('a visitor who declined never has consent switched on', () => {
  assert.equal(consentHarness('declined').granted(), 0, 'a declined visit still granted consent');
});

test('consent stored on an earlier visit switches the pixel on', () => {
  assert.equal(consentHarness('granted').granted(), 1, 'a stored approval did not reach the pixel');
});

test('clicking the banner switches the pixel on, and declining does not', () => {
  const yes = consentHarness(null);
  yes.nodes['#ckOk'].click({});
  assert.equal(yes.granted(), 1, 'clicking accept did not reach the pixel');
  const no = consentHarness(null);
  no.nodes['#ckNo'].click({});
  assert.equal(no.granted(), 0, 'clicking decline reached the pixel anyway');
});
