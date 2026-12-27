/* A payment, end to end through the Worker's front door (index.js): Stripe is
   a stub that answers the session, tax-rate and session-read calls, webhooks
   are signed here with a test secret exactly as Stripe signs them, D1 is
   SQLite, and the apps' Worker is a fake NOTIFY binding. Synthetic buyer only.

   The PayPal integration this replaced recorded and confirmed a $1 order
   made with the public client id as a $1,400 enrolment, and treated a held
   payment as paid. Both are checked here as things that cannot happen. */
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
/* Regular prices here: the 12 days of Christmas deals have their own test
   (holiday.test.mjs), so they are switched off in the Worker's price list. */
(await import('../prices.json')).default.holiday.deals.length = 0;
const prices = JSON.parse(readFileSync(new URL('../prices.json', import.meta.url), 'utf8'));
/* The cap rule (a fee at or over prices.cap books a call instead of paying
   online) is tested on a real course when one is over the cap. When none is,
   a test-only copy of a course priced at the cap stands in, in the Worker's
   price list and in this file's copy, so the rule is still checked. */
if (!Object.values(prices.courses).some((c) => c.price >= prices.cap && !c.capAck)) {
  const live = (await import('../prices.json')).default;
  const [, base] = Object.entries(prices.courses)[0];
  const fake = { ...base, slug: 'test-capped-course', name: 'Test course at the cap', price: prices.cap, capAck: false };
  live.courses['crs-test-capped-course'] = fake;
  prices.courses['crs-test-capped-course'] = { ...fake };
}

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 220) + ']' : ''}`)); };

const [courseId, course] = Object.entries(prices.courses).find(([, c]) => c.hasKit && c.kitCost > 0 && (c.price < prices.cap || c.capAck));
const [cappedId] = Object.entries(prices.courses).find(([, c]) => c.price >= prices.cap && !c.capAck);
const studioId = Object.keys(prices.studios).find((id) => prices.studios[id].address);
const sub = course.price + course.kitCost, tax = Math.round(sub * 13) / 100;
const totalCents = Math.round((sub + tax) * 100);

/* ---------------------------------------------------------- Stripe, stubbed */
const calls = [];
let taxRate = { id: 'txr_test_hst', percentage: 13, inclusive: false, active: true, display_name: 'HST' };
let existingRates = [];
let stripeRefuses = null;   // a message: Stripe answers the session call with this error
/* The account itself (GET /v1/account): charges on unless a test holds it. */
let account = { charges_enabled: true, payouts_enabled: true, requirements: { disabled_reason: null, past_due: [] } };
let accountFails = false;
let accountDelayMs = 0;      // answer the account read this late
let accountHangs = false;    // never answer it (until the caller gives up)
let accountStallsBody = false; // send headers, then never finish the body
const createdRates = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  calls.push({ url: u, method: init.method, headers: init.headers || {}, body: init.body ? new URLSearchParams(init.body) : null });
  if (u.endsWith('/v1/checkout/sessions') && init.method === 'POST') {
    if (stripeRefuses) return new Response(JSON.stringify({ error: { type: 'invalid_request_error', message: stripeRefuses } }), { status: 400 });
    return new Response(JSON.stringify({ id: 'cs_test_NEW123456789', url: 'https://checkout.stripe.com/c/pay/cs_test_NEW123456789' }), { status: 200 });
  }
  const m = u.match(/\/v1\/checkout\/sessions\/(cs_[^/?]+)$/);
  if (m) return new Response(JSON.stringify(sessionObj(/FREE/.test(m[1])
    ? { id: m[1], payment_status: 'no_payment_required', payment_intent: null, amount_total: 0 }
    : { id: m[1] })), { status: 200 });
  if (u.endsWith('/v1/account') && (init.method || 'GET') === 'GET') {
    if (accountHangs) {
      return new Promise((_, reject) => {
        if (init.signal) init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    if (accountStallsBody) {
      const stream = new ReadableStream({ start(c) {
        c.enqueue(new TextEncoder().encode('{"id":"acct_test",'));
        if (init.signal) init.signal.addEventListener('abort', () => c.error(new Error('aborted')));
      } });
      return new Response(stream, { status: 200 });
    }
    const snapshot = { ...account }, fails = accountFails;
    if (accountDelayMs) await new Promise((r) => setTimeout(r, accountDelayMs));
    if (fails) return new Response(JSON.stringify({ error: { type: 'api_error', message: 'try again' } }), { status: 500 });
    return new Response(JSON.stringify({ id: 'acct_test', object: 'account', ...snapshot }), { status: 200 });
  }
  if (u.includes('/v1/tax_rates/')) return new Response(JSON.stringify(taxRate), { status: 200 });
  if (u.includes('/v1/tax_rates?')) return new Response(JSON.stringify({ data: existingRates }), { status: 200 });
  if (u.endsWith('/v1/tax_rates') && init.method === 'POST') {
    const made = { id: 'txr_test_created', object: 'tax_rate', active: true, ...Object.fromEntries(new URLSearchParams(init.body)) };
    made.percentage = Number(made.percentage); made.inclusive = made.inclusive === 'true';
    createdRates.push(made); return new Response(JSON.stringify(made), { status: 200 });
  }
  throw new Error('unexpected fetch ' + u);
};

const SECRET = 'whsec_test_secret';
const told = [];
const waits = [];
const ctx = { waitUntil: (p) => waits.push(p) };
const env = {
  CHECKOUT_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_abc123', STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_HST_RATE: 'txr_test_hst',
  ENROLMENTS: makeDb(SCHEMA),
  NOTIFY: { async enrolment(x) { told.push(x); return { student: 'sent', admins: 2 }; }, async enquiry() { return { admins: 2 }; } },
  ASSETS: { fetch: () => new Response('asset') },
};
const req = (path, init = {}) => worker.fetch(new Request('https://beautycourse.ca' + path, init), env, ctx);
const post = (path, body) => req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

function sessionObj(over = {}) {
  return {
    id: 'cs_test_A1234567890', object: 'checkout.session', livemode: false, created: 1793286245,
    status: 'complete', payment_status: 'paid', payment_intent: 'pi_test_A123',
    currency: 'cad', amount_subtotal: sub * 100, amount_total: totalCents, total_details: { amount_tax: Math.round(tax * 100) },
    customer_details: { name: 'Sam Rivera', email: 'sam@inbox.example.ca', phone: '+15550100199' },
    metadata: { course_id: courseId, with_kit: '1', location_id: studioId, items: `Course fee:${course.price.toFixed(2)}|Kit:${course.kitCost.toFixed(2)}` },
    ...over,
  };
}
function signed(event, { secret = SECRET, t = Math.floor(Date.now() / 1000) } = {}) {
  const body = JSON.stringify(event);
  const sig = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig}`, 'content-type': 'application/json' }, body };
}
const hook = (event, opts) => req('/api/stripe/webhook', signed(event, opts));
const rowFor = (id) => env.ENROLMENTS.prepare('SELECT * FROM enrolments WHERE stripe_session_id = ?').bind(id).first();
const settle = async () => { await Promise.all(waits); waits.length = 0; };

/* ------------------------------------------------------------- config */
let res = await req('/api/checkout/config');
let body = await res.json();
check('checkout is open when key, webhook secret and tax rate are all set', body.enabled === true && body.mode === 'test', JSON.stringify(body));
for (const [what, patch] of [
  ['no secret key', { STRIPE_SECRET_KEY: '' }],
  ['the publishable key pasted as the secret', { STRIPE_SECRET_KEY: 'pk_test_abc' }],
  ['a GitHub token pasted as the secret', { STRIPE_SECRET_KEY: 'github_pat_abc' }],
  ['no webhook secret', { STRIPE_WEBHOOK_SECRET: '' }],
  ['switched off', { CHECKOUT_ENABLED: 'false' }],
]) {
  const saved = { ...env }; Object.assign(env, patch);
  body = await (await req('/api/checkout/config')).json();
  check(`checkout stays shut with ${what}`, body.enabled === false);
  Object.assign(env, saved);
}
env.STRIPE_SECRET_KEY = 'sk_live_abc123';
check('a live key says live', (await (await req('/api/checkout/config')).json()).mode === 'live');
env.STRIPE_SECRET_KEY = 'sk_test_abc123';

/* ------------------------------------------------------------- health */
body = await (await req('/api/checkout/health')).json();
check('health: ready, and says nothing secret', body.ok === true && !JSON.stringify(body).includes('abc123') && !JSON.stringify(body).includes(SECRET), JSON.stringify(body));
taxRate = { ...taxRate, percentage: 5 };
body = await (await req('/api/checkout/health')).json();
check('health catches a tax rate that is not 13%', body.ok === false && /13%/.test(body.reason), JSON.stringify(body));
taxRate = { ...taxRate, percentage: 13 };
env.STRIPE_SECRET_KEY = 'ghp_abcdef';
const before = calls.length;
body = await (await req('/api/checkout/health')).json();
check('a key that is not Stripe\'s is never sent to Stripe', body.ok === false && calls.length === before, JSON.stringify(body));
env.STRIPE_SECRET_KEY = 'sk_test_abc123';

/* ------------------------------------------- a Stripe hold on the account */
/* 29 Oct to 1 Dec 2026: Stripe paused charges until a document and an ID were
   sent, then refused new sessions. The Pay button must shut, not fail. */
const { forgetAccountStatus } = await import('../stripe.js');
account = { charges_enabled: false, payouts_enabled: false, requirements: { disabled_reason: 'requirements.past_due', past_due: ['company.verification.document'] } };
forgetAccountStatus();
body = await (await req('/api/checkout/config')).json();
check('a hold on the account shuts the Pay button', body.enabled === false, JSON.stringify(body));
const sessionsBefore = calls.filter((c) => c.url.endsWith('/v1/checkout/sessions')).length;
const origLog = console.log; const holdLines = []; console.log = (l) => holdLines.push(String(l));
res = await post('/api/checkout/session', { courseId, withKit: false });
console.log = origLog;
body = await res.json();
check('a session asked for during a hold is refused before Stripe is asked', res.status === 503 && /paused/.test(body.error)
  && calls.filter((c) => c.url.endsWith('/v1/checkout/sessions')).length === sessionsBefore, `${res.status} ${JSON.stringify(body)}`);
check('the refusal is logged with Stripe\'s reason, and nothing about the buyer', holdLines.some((l) => /checkout_session_failed/.test(l) && /requirements\.past_due/.test(l)), holdLines.join(' | '));
body = await (await req('/api/checkout/health')).json();
check('health names the hold', body.ok === false && /paused charges/.test(body.reason) && body.account && body.account.chargesEnabled === false, JSON.stringify(body));
const asked = calls.filter((c) => c.url.endsWith('/v1/account')).length;
await req('/api/checkout/config'); await req('/api/checkout/config');
check('the account answer is remembered, so a page view is not a Stripe call', calls.filter((c) => c.url.endsWith('/v1/account')).length === asked);
account = { charges_enabled: true, payouts_enabled: true, requirements: { disabled_reason: null, past_due: [] } };
forgetAccountStatus();
check('once Stripe lifts the hold, the Pay button is back', (await (await req('/api/checkout/config')).json()).enabled === true);
accountFails = true; forgetAccountStatus();
check('if Stripe cannot be asked, checkout stays open (a passing error never shuts it)', (await (await req('/api/checkout/config')).json()).enabled === true);
body = await (await req('/api/checkout/health')).json();
check('health still answers when the account cannot be read', body.ok === true && body.account === null, JSON.stringify(body));
accountFails = false; forgetAccountStatus();

/* Copilot's review of PR 131: the lookup is advisory, so it must not stall,
   pile up, or let a late or failed read undo a known hold. */
const accountReads = () => calls.filter((c) => c.url.endsWith('/v1/account')).length;
let n0 = accountReads();
await req('/api/checkout/config'); await req('/api/checkout/config');
check('once read, the answer serves later requests without another Stripe call', accountReads() === n0 + 1, String(accountReads() - n0));
forgetAccountStatus();

accountHangs = true;
let t0 = Date.now();
body = await (await req('/api/checkout/config')).json();
check('a stalled account read gives up within seconds and leaves checkout open', body.enabled === true && Date.now() - t0 < 5000, `${Date.now() - t0}ms`);
accountHangs = false; forgetAccountStatus();

/* A reply whose headers arrive but whose body never finishes. */
accountStallsBody = true;
t0 = Date.now();
body = await (await req('/api/checkout/config')).json();
check('a reply that stalls halfway also gives up within seconds', body.enabled === true && Date.now() - t0 < 5000, `${Date.now() - t0}ms`);
accountStallsBody = false; forgetAccountStatus();

/* An older, healthy read finishing after a newer one that found a hold. */
accountDelayMs = 60;
const slowOpen = req('/api/checkout/config');            // reads "open", slowly
await new Promise((r) => setTimeout(r, 5));
accountDelayMs = 0;
account = { charges_enabled: false, payouts_enabled: false, requirements: { disabled_reason: 'requirements.past_due', past_due: ['x'] } };
await req('/api/checkout/health');                        // reads the hold, fast
await slowOpen;
check('a late, older read does not reopen checkout over a newer hold', (await (await req('/api/checkout/config')).json()).enabled === false);

/* The health page's own read fails: the hold it already knew still stands. */
accountFails = true;
body = await (await req('/api/checkout/health')).json();
check('a failed health refresh keeps the known hold', body.ok === false && body.account && body.account.chargesEnabled === false, JSON.stringify(body));
check('...and checkout stays shut', (await (await req('/api/checkout/config')).json()).enabled === false);
accountFails = false;
account = { charges_enabled: true, payouts_enabled: true, requirements: { disabled_reason: null, past_due: [] } };
forgetAccountStatus();

/* ---------------------------------------------------- creating a session */
res = await post('/api/checkout/session', { courseId, withKit: true, locationId: studioId, returnPath: `/courses/${course.slug}/`, amount: 1, total: '1.00' });
body = await res.json();
check('a session is made and the buyer is sent to Stripe', res.status === 200 && /^https:\/\/checkout\.stripe\.com\//.test(body.url), JSON.stringify(body));
const made = calls.filter((c) => c.url.endsWith('/v1/checkout/sessions') && c.method === 'POST').pop();
const p = made.body;
check('priced from the list, not the request (amount fields ignored)',
  p.get('line_items[0][price_data][unit_amount]') === String(course.price * 100) && p.get('line_items[1][price_data][unit_amount]') === String(course.kitCost * 100),
  [...p].join('&'));
check('in Canadian dollars', p.get('line_items[0][price_data][currency]') === 'cad');
check('HST is the fixed rate, on every line (no Stripe Tax)', p.get('line_items[0][tax_rates][0]') === 'txr_test_hst' && p.get('line_items[1][tax_rates][0]') === 'txr_test_hst' && !p.has('automatic_tax[enabled]'));
check('a one-time payment', p.get('mode') === 'payment');
check('the course, kit, studio and lines ride on the session', p.get('metadata[course_id]') === courseId && p.get('metadata[with_kit]') === '1' && p.get('metadata[location_id]') === studioId && /^Course fee:.+\|Kit:/.test(p.get('metadata[items]')));
check('...and the course on the payment, for refunds and disputes', p.get('payment_intent_data[metadata][course_id]') === courseId);
check('the buyer comes back to the course page', p.get('success_url') === `https://beautycourse.ca/courses/${course.slug}/?paid={CHECKOUT_SESSION_ID}` && p.get('cancel_url') === `https://beautycourse.ca/courses/${course.slug}/?checkout=cancelled`, p.get('success_url'));
check('a phone number is asked for', p.get('phone_number_collection[enabled]') === 'true');
check('the buyer can enter a promotion code', p.get('allow_promotion_codes') === 'true');
check('the secret key is sent as a bearer token', made.headers.Authorization === 'Bearer sk_test_abc123');

await post('/api/checkout/session', { courseId, withKit: false, returnPath: 'https://evil.example/' });
const off = calls.filter((c) => c.url.endsWith('/v1/checkout/sessions') && c.method === 'POST').pop().body;
check('a return address off this site is replaced, not followed', off.get('success_url').startsWith('https://beautycourse.ca/courses/?paid='), off.get('success_url'));
check('no kit, no kit line', !off.has('line_items[1][price_data][unit_amount]') && off.get('metadata[with_kit]') === '0');

check('no email from the page, none sent to Stripe', !p.has('customer_email') && !off.has('customer_email'));

/* The email asked for on the course page: on to Stripe, and onto the lead
   record before any payment, so a checkout never paid can be followed up. */
res = await post('/api/checkout/session', { courseId, withKit: false, locationId: studioId, returnPath: `/courses/${course.slug}/`, email: '  Sam.Buyer@Example.ca ' });
const withMail = calls.filter((c) => c.url.endsWith('/v1/checkout/sessions') && c.method === 'POST').pop().body;
check('the page\'s email is handed to Stripe, trimmed', res.status === 200 && withMail.get('customer_email') === 'Sam.Buyer@Example.ca', withMail.get('customer_email'));
const startedLead = await env.ENROLMENTS.prepare("SELECT id, stage, source, course_id FROM leads WHERE email = 'sam.buyer@example.ca'").first();
check('...and a lead is recorded before payment, as new', startedLead && startedLead.stage === 'new' && startedLead.source === 'checkout' && startedLead.course_id === courseId, JSON.stringify(startedLead));
const startedEvent = startedLead && await env.ENROLMENTS.prepare("SELECT kind, detail FROM lead_events WHERE lead_id = ? AND kind = 'checkout started'").bind(startedLead.id).first();
check('...with a timeline line saying checkout was started, not paid', startedEvent && /not paid yet/.test(startedEvent.detail), JSON.stringify(startedEvent));
check('...and no marketing consent is assumed from it', !(await env.ENROLMENTS.prepare("SELECT 1 FROM consents WHERE email = 'sam.buyer@example.ca'").first()));
res = await post('/api/checkout/session', { courseId, email: 'not an email' });
const badMail = calls.filter((c) => c.url.endsWith('/v1/checkout/sessions') && c.method === 'POST').pop().body;
check('a malformed email is not sent to Stripe and makes no lead', res.status === 200 && !badMail.has('customer_email'));
check('Stripe\'s page says who is being paid, under the Pay button',
  /^You're paying National Association of Estheticians Inc\. \(beautycourse\.ca\)/.test(withMail.get('custom_text[submit][message]') || ''), withMail.get('custom_text[submit][message]'));

/* The unticked "email me" box (CASL express consent): only a real true, and
   only with a good address, records consent. It has no end date. */
await post('/api/checkout/session', { courseId, email: 'news.yes@example.ca', news: true });
const yes = await env.ENROLMENTS.prepare("SELECT kind, expires_at FROM consents WHERE email = 'news.yes@example.ca'").all();
check('a ticked box records express consent, with no end date',
  yes.results.length === 1 && yes.results[0].kind === 'express' && yes.results[0].expires_at === null, JSON.stringify(yes.results));
await post('/api/checkout/session', { courseId, email: 'news.str@example.ca', news: 'true' });
check('...a string "true" is not a tick', !(await env.ENROLMENTS.prepare("SELECT 1 FROM consents WHERE email = 'news.str@example.ca'").first()));
await post('/api/checkout/session', { courseId, email: 'not an email', news: true });
check('...and a tick with no good address records nothing', !(await env.ENROLMENTS.prepare("SELECT 1 FROM consents WHERE email = 'not an email'").first()));

res = await post('/api/checkout/session', { courseId: 'crs-nope' });
check('an unknown course is refused', res.status === 400);
res = await post('/api/checkout/session', { courseId: cappedId });
check('a course at the $2,000 cap is refused online', res.status === 400 && /cannot be paid for online/.test((await res.json()).error));
env.CHECKOUT_ENABLED = 'false';
res = await post('/api/checkout/session', { courseId });
check('nothing is made while checkout is shut', res.status === 503);
env.CHECKOUT_ENABLED = 'true';

/* A session that could not be made leaves one structured line in the Worker
   log (status, reason, which course or offer), with nothing about the buyer. */
{
  const lines = [], keepLog = console.log, keepErr = console.error;
  console.log = (...a) => lines.push(a.join(' ')); console.error = () => {};
  const mine = () => lines.filter((l) => l.includes('checkout_session_failed')).map((l) => JSON.parse(l));
  const buyer = 'sam.logtest@example.ca';
  const tries = async (what, p, status, want) => {
    lines.length = 0;
    const r = await post('/api/checkout/session', { email: buyer, name: 'Sam Logtest', ...p });
    const got = mine();
    check(`a failed session is logged once: ${what}`, r.status === status && got.length === 1 && got[0].evt === 'checkout_session_failed'
      && got[0].status === status && typeof got[0].reason === 'string' && got[0].reason.length > 0 && Object.entries(want).every(([k, v]) => got[0][k] === v),
      `${r.status} ${JSON.stringify(got)}`);
    check('...and the buyer\'s email and name are not in it', !lines.join('\n').includes(buyer) && !/Logtest/i.test(lines.join('\n')));
  };
  await tries('unknown course', { courseId: 'crs-nope' }, 400, { course_id: 'crs-nope' });
  await tries('a course at the cap', { courseId: cappedId }, 400, { course_id: cappedId });
  await tries('unknown offer', { offer: 'cls-nope', locationId: studioId }, 400, { offer: 'cls-nope', reason: 'Unknown offer' });
  stripeRefuses = `Invalid email address: ${buyer}`;
  await tries('Stripe refuses it', { courseId, withKit: false, locationId: studioId }, 502, { course_id: courseId });
  check('...with Stripe\'s reason kept and the address inside it stripped', /Invalid email address: \[email\]/.test(mine()[0].reason), JSON.stringify(mine()));
  stripeRefuses = null;
  env.CHECKOUT_ENABLED = 'false';
  await tries('checkout shut', { courseId }, 503, { course_id: courseId, reason: 'Checkout is not open yet' });
  env.CHECKOUT_ENABLED = 'true';
  lines.length = 0;
  res = await post('/api/checkout/session', { courseId, withKit: false, locationId: studioId, email: buyer });
  check('a session that opens logs no failure', res.status === 200 && mine().length === 0);
  console.log = keepLog; console.error = keepErr;
}

/* ------------------------------------------------- coming back to the site */
const madeBefore = (await env.ENROLMENTS.prepare('SELECT COUNT(*) AS n FROM enrolments').first()).n;
res = await req('/api/checkout/session?id=cs_test_A1234567890');
body = await res.json();
check('the page can say it is paid, with the total', body.paid === true && body.total === (sub + tax).toFixed(2) && body.currency === 'CAD', JSON.stringify(body));
check('...and what was bought, for the purchase event', body.courseId === courseId && body.withKit === true && body.items.length === 2);
check('coming back records nothing (only the webhook does)', (await env.ENROLMENTS.prepare('SELECT COUNT(*) AS n FROM enrolments').first()).n === madeBefore);
check('a malformed session id is refused before Stripe is asked', (await req('/api/checkout/session?id=../../x')).status === 400);

/* -------------------------------------------------------- the webhook */
res = await req('/api/stripe/webhook', { method: 'POST', body: JSON.stringify({ type: 'checkout.session.completed', data: { object: sessionObj() } }) });
check('an unsigned "paid" is refused', res.status === 400);
res = await hook({ type: 'checkout.session.completed', data: { object: sessionObj() } }, { secret: 'whsec_wrong' });
check('a wrongly signed one is refused', res.status === 400);
res = await hook({ type: 'checkout.session.completed', data: { object: sessionObj() } }, { t: Math.floor(Date.now() / 1000) - 3600 });
check('a replayed old one is refused', res.status === 400);
check('...and none of them recorded or emailed anything', !(await rowFor('cs_test_A1234567890')) && told.length === 0);

res = await hook({ id: 'evt_1', type: 'checkout.session.completed', data: { object: sessionObj() } });
await settle();
let row = await rowFor('cs_test_A1234567890');
check('a signed, paid session is recorded', res.status === 200 && row?.stage === 'paid' && row?.provider === 'stripe', JSON.stringify(row));
check("...with Stripe's totals", row?.total === sub + tax && row?.tax === tax && row?.subtotal === sub, `${row?.subtotal}/${row?.tax}/${row?.total}`);
check('...the kit, the studio, the buyer and the payment intent', row?.with_kit === 1 && row?.location_id === studioId && row?.payer_email === 'sam@inbox.example.ca' && row?.stripe_payment_intent === 'pi_test_A123');
check('the confirmation is sent once', told.length === 1);
const nt = told[0] || {};
check('...naming the course, studio and lines', nt.course === course.name && nt.studio?.name === prices.studios[studioId].name && nt.items?.length === 2 && nt.items[1].label === 'Kit');
check('...with HST and the payment intent as the reference', nt.taxLabel === 'HST (13%)' && nt.tax === tax.toFixed(2) && nt.reference === 'pi_test_A123');
check('...marked as a test in test mode', nt.test === true);
check('...and the seller and refund policy', !!nt.seller?.address && nt.refundPolicy?.items?.length >= 3);
check('no code used: no discount recorded or shown', row?.discount === null && nt.discount === null);


const buyer = await env.ENROLMENTS.prepare('SELECT * FROM leads WHERE email = ?').bind('sam@inbox.example.ca').first();
check('the buyer is on the lead record as enrolled', buyer?.stage === 'enrolled' && buyer?.source === 'checkout' && buyer?.course_id === courseId, JSON.stringify(buyer));
check('...the sale linked to them', !!buyer && (await rowFor('cs_test_A1234567890'))?.lead_id === buyer.id);
check('...with purchase consent kept for two years',
  (await env.ENROLMENTS.prepare("SELECT COUNT(*) AS n FROM consents WHERE lead_id = ? AND kind = 'implied_purchase'").bind(buyer?.id).first())?.n === 1);

res = await hook({ id: 'evt_1', type: 'checkout.session.completed', data: { object: sessionObj() } });
await settle();
check('a redelivered event confirms nothing twice', res.status === 200 && told.length === 1);
check('...and adds nothing to their timeline twice',
  (await env.ENROLMENTS.prepare("SELECT COUNT(*) AS n FROM lead_events WHERE lead_id = ? AND kind = 'paid'").bind(buyer?.id).first())?.n === 1);

/* A bank debit: complete at checkout, paid days later. */
const pend = sessionObj({ id: 'cs_test_PAD1234567', payment_intent: 'pi_test_PAD', payment_status: 'unpaid' });
await hook({ type: 'checkout.session.completed', data: { object: pend } });
await settle();
row = await rowFor('cs_test_PAD1234567');
check('an unpaid (pending) session is recorded as pending, not paid', row?.stage === 'payment pending', row?.stage);
check('...and nobody is told they are enrolled', told.length === 1);
await hook({ type: 'checkout.session.async_payment_succeeded', data: { object: { ...pend, payment_status: 'paid' } } });
await settle();
row = await rowFor('cs_test_PAD1234567');
check('when it clears it moves to paid', row?.stage === 'paid' && row?.payment_status === 'paid', `${row?.stage} ${row?.payment_status}`);
check('...and is confirmed then, once', told.length === 2);
await hook({ type: 'checkout.session.async_payment_succeeded', data: { object: { ...pend, payment_status: 'paid' } } });
await settle();
check('a repeat of that confirms nothing more', told.length === 2);

const pend2 = sessionObj({ id: 'cs_test_PAD2234567', payment_intent: 'pi_test_PAD2', payment_status: 'unpaid' });
await hook({ type: 'checkout.session.completed', data: { object: pend2 } });
await hook({ type: 'checkout.session.async_payment_failed', data: { object: pend2 } });
await settle();
check('a debit that fails is marked failed, never confirmed', (await rowFor('cs_test_PAD2234567'))?.stage === 'payment failed' && told.length === 2);

/* The completed event missed; the cleared one arrives alone. */
const lone = sessionObj({ id: 'cs_test_LONE234567', payment_intent: 'pi_test_LONE' });
await hook({ type: 'checkout.session.async_payment_succeeded', data: { object: lone } });
await settle();
check('a cleared payment whose first event was missed is still recorded and confirmed', (await rowFor('cs_test_LONE234567'))?.stage === 'paid' && told.length === 3);

/* Refunds and disputes come later, naming only the payment. */
await hook({ type: 'charge.refunded', data: { object: { payment_intent: 'pi_test_A123', refunded: false, amount_refunded: 10000 } } });
check('a partial refund is recorded', (await rowFor('cs_test_A1234567890'))?.stage === 'partly refunded');
await hook({ type: 'charge.refunded', data: { object: { payment_intent: 'pi_test_A123', refunded: true } } });
check('a full refund is recorded', (await rowFor('cs_test_A1234567890'))?.stage === 'refunded');
await hook({ type: 'charge.dispute.created', data: { object: { payment_intent: 'pi_test_PAD', reason: 'fraudulent' } } });
check('a dispute is recorded', (await rowFor('cs_test_PAD1234567'))?.stage === 'disputed');
await hook({ type: 'charge.dispute.closed', data: { object: { payment_intent: 'pi_test_PAD', status: 'won' } } });
check('a dispute won returns the sale to paid', (await rowFor('cs_test_PAD1234567'))?.stage === 'paid');
res = await hook({ type: 'customer.created', data: { object: {} } });
check('an event it does not handle is acknowledged, so Stripe stops retrying', res.status === 200);
check('none of those emailed anybody', told.length === 3);

/* A paid session whose total does not match the price list is recorded
   (the money moved) and logged loudly. */
const logged = [];
const origErr = console.error;
console.error = (...a) => logged.push(a.join(' '));
await hook({ type: 'checkout.session.completed', data: { object: sessionObj({ id: 'cs_test_ODD1234567', payment_intent: 'pi_test_ODD', amount_total: 100 }) } });
await settle();
console.error = origErr;
check('a total that disagrees with the price list is recorded and shouted about',
  (await rowFor('cs_test_ODD1234567'))?.total === 1 && logged.some((l) => /price list says/.test(l)), logged.join(' | '));

/* ------------------------------------------- the HST rate, found or made */
const { hstRate } = await import('../stripe.js');
const bare = { ...env, STRIPE_HST_RATE: '', STRIPE_SECRET_KEY: 'sk_test_bare1' };
check('config does not need a tax rate any more', (await (await worker.fetch(new Request('https://beautycourse.ca/api/checkout/config'), bare, ctx)).json()).enabled === true);
existingRates = [
  { id: 'txr_other', active: true, inclusive: false, percentage: 5, tax_type: 'gst' },
  { id: 'txr_on_hst', active: true, inclusive: false, percentage: 13, state: 'ON', tax_type: 'hst' },
];
check('an existing Ontario 13% exclusive rate is found and used', (await hstRate(bare)) === 'txr_on_hst' && createdRates.length === 0);
const before2 = calls.length;
check('...and remembered, without asking Stripe again', (await hstRate(bare)) === 'txr_on_hst' && calls.length === before2);
existingRates = [{ id: 'txr_inclusive', active: true, inclusive: true, percentage: 13, state: 'ON' }];
const fresh = { ...bare, STRIPE_SECRET_KEY: 'sk_test_bare2' };
check('with none suitable, one is created', (await hstRate(fresh)) === 'txr_test_created' && createdRates.length === 1);
const cr = createdRates[0] || {};
check('...as HST, 13%, exclusive, Canada / Ontario', cr.display_name === 'HST' && cr.percentage === 13 && cr.inclusive === false && cr.country === 'CA' && cr.state === 'ON' && cr.tax_type === 'hst', JSON.stringify(cr));
res = await worker.fetch(new Request('https://beautycourse.ca/api/checkout/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ courseId }) }), fresh, ctx);
const lastSess = calls.filter((c) => c.url.endsWith('/v1/checkout/sessions') && c.method === 'POST').pop().body;
check('a session uses the created rate', res.status === 200 && lastSess.get('line_items[0][tax_rates][0]') === 'txr_test_created');
check('a rate named in the settings still wins', (await hstRate({ ...fresh, STRIPE_HST_RATE: 'txr_forced' })) === 'txr_forced');

/* PayPal is gone from the front door. */
for (const path of ['/api/checkout/order', '/api/checkout/capture']) {
  check(`${path} no longer exists`, (await post(path, {})).status === 404);
}

/* A promotion code: Stripe takes it off before HST. The record keeps the list
   subtotal and the discount, so subtotal - discount + tax = total. */
{
  const off = 100, dsub = sub - off, dtax = Math.round(dsub * 13) / 100;
  told.length = 0;
  await hook({ id: 'evt_promo', type: 'checkout.session.completed', data: { object: sessionObj({
    id: 'cs_test_PROMO123456', payment_intent: 'pi_test_PROMO',
    customer_details: { name: 'Pat Promo', email: 'pat@inbox.example.ca', phone: '+15550100200' },
    amount_total: Math.round((dsub + dtax) * 100),
    total_details: { amount_tax: Math.round(dtax * 100), amount_discount: off * 100 } }) } });
  await settle();
  const pr = await rowFor('cs_test_PROMO123456');
  check('a promo code: the discount is recorded', pr?.discount === off && pr?.subtotal === sub, JSON.stringify(pr));
  check('...and the rows add up to what was paid', Math.abs(pr.subtotal - pr.discount + pr.tax - pr.total) < 0.005, `${pr?.subtotal}-${pr?.discount}+${pr?.tax} vs ${pr?.total}`);
  check('...and the confirmation carries it', told[0]?.discount === off.toFixed(2));
}

/* A 100%-off code (a scholarship award, a staff test): Stripe completes the
   session with nothing to pay and no PaymentIntent. That is an enrolment. */
{
  told.length = 0;
  const free = sessionObj({
    id: 'cs_test_FREE123456', payment_intent: null, payment_status: 'no_payment_required',
    customer_details: { name: 'Fee Free', email: 'free@inbox.example.ca', phone: '+15550100201' },
    amount_total: 0, total_details: { amount_tax: 0, amount_discount: sub * 100 } });
  const logs = []; const keep = console.error; console.error = (...a) => logs.push(a.join(' '));
  await hook({ id: 'evt_free', type: 'checkout.session.completed', data: { object: free } });
  await settle();
  console.error = keep;
  const fr = await rowFor('cs_test_FREE123456');
  check('a no-cost order is recorded as paid', fr?.stage === 'paid' && fr?.total === 0 && fr?.discount === sub, JSON.stringify(fr));
  check('...the student is confirmed, with the session as the reference', told.length === 1 && told[0]?.reference === 'cs_test_FREE123456' && told[0]?.total === '0.00', JSON.stringify(told[0]));
  check('...and becomes an enrolled lead', (await env.ENROLMENTS.prepare("SELECT stage FROM leads WHERE email = 'free@inbox.example.ca'").first())?.stage === 'enrolled');
  check('...without a false "price list" alarm', !logs.some((l) => /price list says/.test(l)), logs.join(' | '));
  const back = await (await req('/api/checkout/session?id=cs_test_FREE123456')).json();
  check('...and the page they return to says it is done', back.paid === true && back.pending === false && back.total === '0.00', JSON.stringify(back));
}

/* ------------------------------------------- where the buyer came from */
{
  const src = { f: { s: 'facebook', m: 'paid', c: 'dec-lashes', l: '/courses/x/', at: '2026-12-10' }, last: { s: 'facebook', m: 'paid', c: 'dec-lashes', fb: 1 } };
  res = await post('/api/checkout/session', { courseId, withKit: false, locationId: studioId, returnPath: `/courses/${course.slug}/`, source: src });
  const sp = calls.filter((c) => c.url.endsWith('/v1/checkout/sessions') && c.method === 'POST').pop().body;
  check('the page\'s touches ride on the session as metadata', JSON.parse(sp.get('metadata[src]') || '{}').last?.m === 'paid', sp.get('metadata[src]'));
  check('Stripe\'s page asks "How did you hear about us?", optional', sp.get('custom_fields[0][key]') === 'heard' && sp.get('custom_fields[0][optional]') === 'true'
    && sp.get('custom_fields[0][type]') === 'dropdown' && sp.get('custom_fields[0][dropdown][options][0][value]') === 'instagram');
  res = await post('/api/checkout/session', { courseId, withKit: false, locationId: studioId, returnPath: `/courses/${course.slug}/`, source: 'nonsense' });
  const np = calls.filter((c) => c.url.endsWith('/v1/checkout/sessions') && c.method === 'POST').pop().body;
  check('junk instead of touches: nothing kept, the session still made', res.status === 200 && !np.has('metadata[src]'));

  await hook({ id: 'evt_src', type: 'checkout.session.completed', data: { object: sessionObj({
    id: 'cs_test_SRC1234567', payment_intent: 'pi_test_SRC', customer_details: { name: 'Ad Clicker', email: 'ads@inbox.example.ca' },
    metadata: { ...sessionObj().metadata, src: JSON.stringify(src) } }) } });
  await settle();
  const r1 = await rowFor('cs_test_SRC1234567');
  check('a sale from a tagged Meta ad is recorded as Meta ads', r1?.channel === 'meta_ads' && JSON.parse(r1.src).f.c === 'dec-lashes', JSON.stringify(r1));
  const l1 = await env.ENROLMENTS.prepare('SELECT * FROM leads WHERE email = ?').bind('ads@inbox.example.ca').first();
  check('...and so is the buyer\'s lead', l1?.channel === 'meta_ads');

  await hook({ id: 'evt_heard', type: 'checkout.session.completed', data: { object: sessionObj({
    id: 'cs_test_HRD1234567', payment_intent: 'pi_test_HRD', customer_details: { name: 'Friend Sent', email: 'friend@inbox.example.ca' },
    custom_fields: [{ key: 'heard', type: 'dropdown', dropdown: { value: 'friend' } }] }) } });
  await settle();
  const r2 = await rowFor('cs_test_HRD1234567');
  check('no touches, "a friend" on Stripe\'s page: word of mouth', r2?.channel === 'referral' && r2?.heard === 'friend', JSON.stringify(r2));
}

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
