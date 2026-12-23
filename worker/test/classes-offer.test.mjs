/* Prescheduled workshops on /classes/ (content/classes.json -> prices.workshops,
   blackfriday.js offers): charged at Kalleigh's promo price at the class's own
   studio, on sale until the class starts, the buyer comes back to /classes/,
   and a class over several days books every day. Stripe is a stub. */
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { makeDb, SCHEMA } from './d1-shim.mjs';

registerHooks({
  load(url, context, next) {
    if (url.endsWith('.json')) {
      return { format: 'module', source: `export default ${readFileSync(new URL(url), 'utf8')};`, shortCircuit: true };
    }
    return next(url, context);
  },
});
const { default: worker } = await import('../index.js');
const { offerQuote, whenText, workshopDays } = await import('../blackfriday.js');
const prices = JSON.parse(readFileSync(new URL('../prices.json', import.meta.url), 'utf8'));
Date.now = () => Date.parse('2026-12-07T12:00:00-05:00');
let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 260) + ']' : ''}`)); };
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  calls.push({ url: u, method: init.method, body: init.body ? new URLSearchParams(init.body) : null });
  if (u.endsWith('/v1/checkout/sessions') && init.method === 'POST') {
    return new Response(JSON.stringify({ id: 'cs_test_BF123456789', url: 'https://checkout.stripe.com/c/pay/cs_test_BF123456789' }), { status: 200 });
  }
  if (u.includes('/v1/tax_rates/')) return new Response(JSON.stringify({ id: 'txr_test_hst', percentage: 13, inclusive: false, active: true }), { status: 200 });
  throw new Error('unexpected fetch ' + u);
};

const SECRET = 'whsec_test_secret';
const told = [];
const waits = [];
const ctx = { waitUntil: (p) => waits.push(p) };
const env = {
  CHECKOUT_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_abc123', STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_HST_RATE: 'txr_test_hst',
  ENROLMENTS: makeDb(SCHEMA),
  NOTIFY: { async enrolment(x) { told.push(x); return { student: 'sent', admins: 2 }; } },
  ASSETS: { fetch: () => new Response('asset') },
};
const req = (path, init = {}) => worker.fetch(new Request('https://beautycourse.ca' + path, init), env, ctx);
const post = (path, body) => req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const lastSession = () => calls.filter((c) => c.url.endsWith('/v1/checkout/sessions') && c.method === 'POST').pop().body;
function signed(event) {
  const b = JSON.stringify(event), t = Math.floor(Date.now() / 1000);
  return { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${createHmac('sha256', SECRET).update(`${t}.${b}`).digest('hex')}`, 'content-type': 'application/json' }, body: b };
}

const ws = prices.workshops;
check('every ready class with a promo is on sale, one studio each', ws.length >= 10
  && ws.every((o) => prices.courses[o.courseId] && o.locations.length === 1 && o.price < prices.courses[o.courseId].price && o.ends));
const tw = ws.find((o) => o.id === 'cls-2026-12-15-threading-rch');
check('Dec 15 threading runs at Richmond Hill too', tw && tw.price === 250 && tw.locations[0] === 'loc-rch' && tw.ends === '2026-12-15T15:00:00Z', JSON.stringify(tw));
let q = offerQuote(prices, tw.id, 'loc-rch', false);
check('a class is priced at its promo, HST on top', q.items[0].unit_amount.value === '250.00' && q.amount.value === (250 * 1.13).toFixed(2), JSON.stringify(q.amount));
check('...another studio is refused', offerQuote(prices, tw.id, 'loc-stc', false).error === 'That workshop is not at that studio');
const realNow = Date.now;
Date.now = () => Date.parse('2026-12-15T10:01:00-05:00');
check('...and once it has started it is no longer on sale', offerQuote(prices, tw.id, 'loc-rch', false).status === 410);
Date.now = realNow;

const nail = ws.find((o) => o.id === 'cls-2026-12-18-grand-master-nail-nf');
check('the three-day nail class reads as it will be held', whenText(nail) === 'December 18 to December 20, 9:00 am to 5:00 pm each day', whenText(nail));
check('...and has a day for each day', workshopDays(nail).map((d) => d.start).join() === '2026-12-18T09:00,2026-12-19T09:00,2026-12-20T09:00');

let res = await post('/api/checkout/session', { offer: tw.id, locationId: 'loc-rch', withKit: false, courseId: 'crs-threading', amount: 1 });
let body = await res.json();
check('a class goes to Stripe', res.status === 200 && /checkout\.stripe\.com/.test(body.url), JSON.stringify(body));
let p = lastSession();
check('...at the promo price, whatever the request says', p.get('line_items[0][price_data][unit_amount]') === '25000');
check('...with no promotion code box', p.get('allow_promotion_codes') === 'false');
check('...and the buyer comes back to the classes page', p.get('success_url') === 'https://beautycourse.ca/classes/?paid={CHECKOUT_SESSION_ID}', p.get('success_url'));

/* The email asked for on /classes/ (assets/blackfriday.js): a reservation that
   is never paid still leaves a lead, with a "checkout started" line, and the
   email goes on to Stripe. Without one (an old cached page) nothing is made. */
check('a class reserved with no email records no lead', !(await env.ENROLMENTS.prepare('SELECT 1 FROM leads').first()));
res = await post('/api/checkout/session', { offer: tw.id, locationId: 'loc-rch', withKit: false, email: '  Sam.Reserve@Example.ca ',
  source: { utm_source: 'instagram', utm_medium: 'social' } });
body = await res.json();
check('a class reserved with an email still goes to Stripe', res.status === 200 && /checkout\.stripe\.com/.test(body.url), JSON.stringify(body));
check('...with the email handed to Stripe, trimmed', lastSession().get('customer_email') === 'Sam.Reserve@Example.ca', lastSession().get('customer_email'));
const reserved = await env.ENROLMENTS.prepare("SELECT id, stage, source, course_id, location_id FROM leads WHERE email = 'sam.reserve@example.ca'").first();
check('...and a lead is recorded before payment, for that course and studio',
  reserved && reserved.stage === 'new' && reserved.source === 'checkout' && reserved.course_id === tw.courseId && reserved.location_id === 'loc-rch', JSON.stringify(reserved));
const reservedEvent = reserved && await env.ENROLMENTS.prepare("SELECT kind, detail FROM lead_events WHERE lead_id = ? AND kind = 'checkout started'").bind(reserved.id).first();
check('...with a "checkout started" line, not paid yet', reservedEvent && /not paid yet/.test(reservedEvent.detail), JSON.stringify(reservedEvent));
res = await post('/api/checkout/session', { offer: tw.id, locationId: 'loc-rch', withKit: false, email: 'not an email' });
check('a malformed email makes no second lead', res.status === 200 && (await env.ENROLMENTS.prepare('SELECT COUNT(*) AS n FROM leads').first()).n === 1);
check('...the reservation with the box unticked records no consent', !(await env.ENROLMENTS.prepare("SELECT 1 FROM consents WHERE email = 'sam.reserve@example.ca'").first()));
res = await post('/api/checkout/session', { offer: tw.id, locationId: 'loc-rch', withKit: false, email: 'kim.news@example.ca', news: true });
const kimConsent = await env.ENROLMENTS.prepare("SELECT kind, expires_at FROM consents WHERE email = 'kim.news@example.ca'").first();
check('a class reserved with the box ticked records express consent', res.status === 200 && kimConsent && kimConsent.kind === 'express' && kimConsent.expires_at === null, JSON.stringify(kimConsent));

/* The page script itself, in a bare-bones DOM: it asks for the email, blocks
   Reserve My Spot until there is a good one, and sends it with the request. */
{
  const { runInNewContext } = await import('node:vm');
  const mk = () => ({ children: [], value: '', hidden: false, attrs: {}, appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = v; }, scrollIntoView() {}, focus() { this.focused = true; },
    checkValidity() { return /^[^\s@]+@[^\s@]+$/.test(this.value.trim()); }, addEventListener(t, f) { this.on = f; } });
  const msg = mk(), go = mk(), list = mk(), studio = { value: 'loc-rch' }, grid = mk();
  const inserted = [];
  list.parentNode = { insertBefore: (n, ref) => inserted.push([n, ref]) };
  const card = { querySelector: (q) => ({ '[data-go]': go, '[data-kit]': null, '[data-studio]': studio, h2: { textContent: 'Threading' } })[q],
    getAttribute: () => tw.id };
  const root = { querySelector: (q) => (q === '[data-msg]' ? msg : q === '[data-live-classes]' ? list : null), querySelectorAll: () => [card] };
  const sent = [];
  runInNewContext(readFileSync(new URL('../../assets/blackfriday.js', import.meta.url), 'utf8'), {
    document: { getElementById: () => root, createElement: mk, createTextNode: (t) => ({ textContent: t }) },
    window: { naeSource: () => ({ utm_source: 'instagram' }) },
    location: { search: '', pathname: '/classes/', assign() {} }, history: { replaceState() {} },
    URLSearchParams, sessionStorage: {},
    fetch: async (u, init) => {
      if (u === '/api/checkout/config') return { ok: true, json: async () => ({ enabled: true }) };
      sent.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ url: 'https://checkout.stripe.com/x' }) };
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  check('...and with checkout open, Reserve My Spot stays', go.hidden === false);
  const field = inserted[0] && inserted[0][0];
  const input = field && field.children[1];
  check('/classes/ asks for the email once, above the workshops, in the course pages\' field',
    field && field.className === 'co-where bf-email' && inserted[0][1] === list && input.type === 'email' && input.required
    && input.autocomplete === 'email' && input.name === 'email');
  const box = inserted[1] && inserted[1][0], who = inserted[2] && inserted[2][0];
  const tick = box && box.children[0];
  check('...then an unticked "email me" box, and who they are booking with',
    box && box.className === 'co-news' && tick.type === 'checkbox' && tick.id === 'bf-news' && !tick.checked
    && who && /National Association of Estheticians Inc\./.test(who.textContent) && /Stripe/.test(who.textContent));
  go.on();
  check('...Reserve My Spot with no email is blocked with a message, and sends nothing', sent.length === 0 && msg.hidden === false
    && /email/i.test(msg.textContent) && input.focused === true, msg.textContent);
  input.value = 'a@b';
  go.on();
  check('...an address the Worker would drop is blocked too', sent.length === 0);
  input.value = ' sam@inbox.example.ca ';
  go.on();
  check('...a good one goes to the checkout as "email", trimmed, with the offer and the source',
    sent.length === 1 && sent[0].email === 'sam@inbox.example.ca' && sent[0].offer === tw.id && sent[0].locationId === 'loc-rch'
    && sent[0].source && sent[0].source.utm_source === 'instagram', JSON.stringify(sent));
  check('...with news false while the box is unticked', sent[0].news === false);
  tick.checked = true;
  go.on();
  check('...and true once ticked', sent.length === 2 && sent[1].news === true, JSON.stringify(sent[1]));
}

/* During a Stripe hold the checkout says closed (worker/stripe.js
   accountStatus): the reservation controls go, and the page's own Book a call
   link is offered instead of a button that can only be refused. */
{
  const { runInNewContext } = await import('node:vm');
  const mk = (tag = 'DIV') => ({ tagName: tag, children: [], value: '', hidden: false, attrs: {}, appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = v; }, scrollIntoView() {}, focus() {}, closest() { return null; },
    checkValidity() { return true; }, addEventListener(t, f) { this.on = f; } });
  const msg = mk('P'), go = mk('BUTTON'), list = mk(), kit = mk('INPUT'), kitLabel = mk('LABEL');
  kit.closest = () => kitLabel;
  const inserted = [];
  list.parentNode = { insertBefore: (n) => inserted.push(n) };
  const card = { querySelector: (q) => ({ '[data-go]': go, '[data-kit]': kit, '[data-studio]': { value: 'loc-rch' }, h2: { textContent: 'Threading' } })[q],
    querySelectorAll: () => [go, kit], getAttribute: () => tw.id };
  const root = { querySelector: (q) => (q === '[data-msg]' ? msg : q === '[data-live-classes]' ? list : null),
    querySelectorAll: (q) => (q === '[data-offer]' ? [card] : inserted) };
  const sent = [];
  runInNewContext(readFileSync(new URL('../../assets/blackfriday.js', import.meta.url), 'utf8'), {
    document: { getElementById: () => root, createElement: (t) => mk(String(t).toUpperCase()), createTextNode: (t) => ({ textContent: t }),
      querySelector: (q) => (/calendar\.app\.google/.test(q) ? { href: 'https://calendar.app.google/LCuCVyxqmcADXTeH6' } : null) },
    window: {}, location: { search: '', pathname: '/classes/', assign() {} }, history: { replaceState() {} },
    URLSearchParams, sessionStorage: {},
    fetch: async (u, init) => {
      if (u === '/api/checkout/config') return { ok: true, json: async () => ({ enabled: false }) };
      sent.push(u); return { ok: false, json: async () => ({}) };
    },
  });
  await new Promise((r) => setTimeout(r, 0));
  const link = msg.children.find((c) => c.href);
  check('during a hold /classes/ hides Reserve My Spot, the kit box and the email fields',
    go.hidden === true && go.disabled === true && kitLabel.hidden === true && inserted.length === 3 && inserted.every((n) => n.hidden === true));
  check('...and says online payment is paused, with the page\'s own Book a call link',
    msg.hidden === false && /paused/.test(msg.textContent) && link && link.href === 'https://calendar.app.google/LCuCVyxqmcADXTeH6', JSON.stringify(msg.children));
  check('...and asks the checkout for nothing else', sent.length === 0, JSON.stringify(sent));
}

/* Back from Stripe during a hold: the cancellation line stays, it is not
   replaced by the paused line when the config answer arrives. */
{
  const { runInNewContext } = await import('node:vm');
  const mk = (tag = 'DIV') => ({ tagName: tag, children: [], value: '', hidden: false, attrs: {}, appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = v; }, scrollIntoView() {}, focus() {}, closest() { return null; },
    checkValidity() { return true; }, addEventListener(t, f) { this.on = f; } });
  const msg = mk('P'), go = mk('BUTTON'), list = mk();
  list.parentNode = { insertBefore() {} };
  const card = { querySelector: (q) => ({ '[data-go]': go, '[data-kit]': null, '[data-studio]': { value: 'loc-rch' }, h2: { textContent: 'Threading' } })[q],
    querySelectorAll: () => [go], getAttribute: () => tw.id };
  const root = { querySelector: (q) => (q === '[data-msg]' ? msg : q === '[data-live-classes]' ? list : null),
    querySelectorAll: (q) => (q === '[data-offer]' ? [card] : []) };
  const loc = { search: '?checkout=cancelled', pathname: '/classes/', assign() {} };
  runInNewContext(readFileSync(new URL('../../assets/blackfriday.js', import.meta.url), 'utf8'), {
    document: { getElementById: () => root, createElement: (t) => mk(String(t).toUpperCase()), createTextNode: (t) => ({ textContent: t }),
      querySelector: () => ({ href: 'https://calendar.app.google/LCuCVyxqmcADXTeH6' }) },
    window: {}, location: loc, history: { replaceState() { loc.search = ''; } },
    URLSearchParams, sessionStorage: {},
    fetch: async (u) => (u === '/api/checkout/config' ? { ok: true, json: async () => ({ enabled: false }) } : { ok: false, json: async () => ({}) }),
  });
  await new Promise((r) => setTimeout(r, 0));
  check('back from Stripe during a hold, the cancellation line is not replaced (controls still hidden)',
    /cancelled/.test(msg.textContent) && !/paused/.test(msg.textContent) && go.hidden === true, msg.textContent);
}

/* Paid: the three-day class books all three days. */
const total = Math.round(1500 * 1.13 * 100);
const session = {
  id: 'cs_test_CLSPAID1234', object: 'checkout.session', livemode: false, created: Math.floor(Date.now() / 1000),
  status: 'complete', payment_status: 'paid', payment_intent: 'pi_test_CLS1',
  currency: 'cad', amount_subtotal: 150000, amount_total: total, total_details: { amount_tax: total - 150000 },
  customer_details: { name: 'Sam Test', email: 'sam@inbox.example.ca' },
  metadata: { course_id: nail.courseId, with_kit: '0', location_id: 'loc-nf', items: 'Course fee:1500.00', offer: nail.id },
};
const logs = []; const keep = console.error; console.error = (...a) => logs.push(a.join(' '));
res = await req('/api/stripe/webhook', signed({ id: 'evt_cls', type: 'checkout.session.completed', data: { object: session } }));
await Promise.all(waits);
console.error = keep;
check('the webhook takes a paid class', res.status === 200);
const seats = (await env.ENROLMENTS.prepare('SELECT starts_at, ends_at, location_id FROM class_bookings WHERE student_email = ? ORDER BY starts_at').bind('sam@inbox.example.ca').all()).results;
check('...booked on each of the three days', seats.length === 3 && seats[2].starts_at === '2026-12-20T09:00' && seats[2].ends_at === '2026-12-20T17:00'
  && seats.every((s) => s.location_id === 'loc-nf'), JSON.stringify(seats));
check('...the confirmation says when it is', told[0]?.workshop === 'December 18 to December 20, 9:00 am to 5:00 pm each day, Niagara Falls', JSON.stringify(told[0]));
check('...and no false price alarm', !logs.some((l) => /price list says/.test(l)), logs.join(' | '));

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
