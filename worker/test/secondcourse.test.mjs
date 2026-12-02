/* A second course is 20% off its course fee (worker/secondcourse.js;
   Kalleigh to a student, 2 Dec 2026). Through the Worker's front door, with
   Stripe and the accounts Worker stubbed: who gets it, what the page is told,
   what Stripe is asked to charge, and that the webhook accepts the total.
   Synthetic people only. */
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
const prices = JSON.parse(readFileSync(new URL('../prices.json', import.meta.url), 'utf8'));

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 260) + ']' : ''}`)); };

/* Two different courses with kits, under the online cap. */
const ok = Object.entries(prices.courses).filter(([, c]) => c.hasKit && c.kitCost > 0 && (c.price < prices.cap || c.capAck));
const [[firstId], [secondId, second]] = ok;
const money = (n) => Math.round(n * 100) / 100;
const fee = money(second.price * 0.8), sub = money(fee + second.kitCost), tax = Math.round(sub * 13) / 100;

/* ------------------------------------------------- Stripe and accounts, stubbed */
const sessions = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.endsWith('/v1/checkout/sessions') && init.method === 'POST') {
    sessions.push(new URLSearchParams(init.body));
    return new Response(JSON.stringify({ id: 'cs_test_SC0000000001', url: 'https://checkout.stripe.com/c/pay/cs_test_SC0000000001' }), { status: 200 });
  }
  if (u.includes('/v1/tax_rates/')) return new Response(JSON.stringify({ id: 'txr_test_hst', percentage: 13, inclusive: false, active: true }), { status: 200 });
  throw new Error('unexpected fetch ' + u);
};
const PEOPLE = {
  'sid=pat': { email: 'Pat@Example.ca', emailVerified: true },      // bought a course on the site
  'sid=kim': { email: 'kim@example.ca', emailVerified: true },      // paid in person, recorded in Students
  'sid=bf': { email: 'bf@example.ca', emailVerified: true },        // only a Black Friday workshop
  'sid=pp': { email: 'pp@example.ca', emailVerified: true },        // only an old PayPal record
  'sid=new': { email: 'new@example.ca', emailVerified: true },      // nothing bought yet
  'sid=unc': { email: 'unc@example.ca', emailVerified: false },     // bought, email not confirmed
};
const SECRET = 'whsec_test_secret';
const waits = [];
const errors = [];
const realError = console.error;
console.error = (...a) => { errors.push(a.join(' ')); };
const env = {
  CHECKOUT_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_abc123', STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_HST_RATE: 'txr_test_hst',
  ENROLMENTS: makeDb(SCHEMA),
  ACCOUNTS: { async fetch(r) {
    const u = PEOPLE[r.headers.get('Cookie') || ''];
    return u ? new Response(JSON.stringify({ user: u }), { status: 200 }) : new Response('{}', { status: 401 });
  } },
  NOTIFY: { async enrolment() { return { student: 'sent', admins: 1 }; }, async enquiry() { return {}; } },
  ASSETS: { fetch: () => new Response('asset') },
};
const ctx = { waitUntil: (p) => waits.push(p) };
const req = (path, init = {}) => worker.fetch(new Request('https://beautycourse.ca' + path, init), env, ctx);
const as = (who) => (who ? { Cookie: who } : {});
const quoteFor = async (id, who, kit = true) => (await req(`/api/checkout/quote?courseId=${id}&kit=${kit ? 1 : 0}`, { headers: as(who) })).json();
const buy = (id, who) => req('/api/checkout/session', { method: 'POST', headers: { 'content-type': 'application/json', ...as(who) },
  body: JSON.stringify({ courseId: id, withKit: true, locationId: '', returnPath: '/courses/' }) });

const db = env.ENROLMENTS;
const enrol = (id, email, courseId, courseName, provider = 'stripe', stage = 'paid') => db.prepare(
  `INSERT INTO enrolments (id, created_at, course_id, course_name, payer_email, stage, stage_since, provider)
   VALUES (?, '2026-11-20T10:00:00Z', ?, ?, ?, ?, '2026-11-20T10:00:00Z', ?)`).bind(id, courseId, courseName, email, stage, provider).run();
await enrol('e1', 'pat@example.ca', firstId, 'First course');
await enrol('e2', 'bf@example.ca', firstId, 'Basic Body Waxing (Black Friday workshop)');
await enrol('e3', 'pp@example.ca', firstId, 'First course', 'paypal');
await enrol('e4', 'unc@example.ca', firstId, 'First course');
await enrol('e5', 'new@example.ca', firstId, 'First course', 'stripe', 'payment pending');
/* The Students app's own record of a course paid in person (nae-inc). */
await db.prepare(`CREATE TABLE IF NOT EXISTS student_courses (id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, course_id TEXT, status TEXT NOT NULL, paid TEXT NOT NULL)`).run();
await db.prepare(`INSERT INTO leads (id, created_at, updated_at, email, source, stage, stage_since) VALUES ('l-kim', 'x', 'x', 'kim@example.ca', 'import', 'enrolled', 'x')`).run();
await db.prepare(`INSERT INTO student_courses (id, lead_id, course_id, status, paid) VALUES ('sc1', 'l-kim', ?, 'completed', 'yes')`).bind(firstId).run();

/* ------------------------------------------------------------ the quote */
let q = await quoteFor(secondId, 'sid=pat');
const line = q.items?.[0];
check('a student who bought a course gets 20% off the next course fee', Number(line?.value) === fee && /20% off, second course/.test(line?.name), JSON.stringify(q));
check('...not off the kit', Number(q.items?.[1]?.value) === second.kitCost);
check('...HST on what is left, and the total adds up', Number(q.subtotal) === sub && Number(q.tax) === tax && Number(q.total) === money(sub + tax), JSON.stringify(q));
check('...and the page is told what was saved', q.secondCourse?.percent === 20 && Number(q.secondCourse?.saved) === money(second.price - fee) && q.signedIn === true);
q = await quoteFor(firstId, 'sid=pat');
check('buying the same course again is full price', Number(q.items?.[0]?.value) === prices.courses[firstId].price && q.secondCourse === null);
q = await quoteFor(secondId, 'sid=kim');
check('a course paid in person and recorded in Students counts', q.secondCourse?.percent === 20);
for (const [who, what] of [['sid=bf', 'a Black Friday workshop alone'], ['sid=pp', 'an old PayPal record'], ['sid=new', 'a payment still pending'],
  ['sid=unc', 'an unconfirmed email address']]) {
  q = await quoteFor(secondId, who);
  check(`no discount with ${what}`, Number(q.items?.[0]?.value) === second.price && q.secondCourse === null && q.signedIn === true, JSON.stringify(q));
}
q = await quoteFor(secondId, null);
check('signed out: full price, and the page knows to suggest signing in', Number(q.items?.[0]?.value) === second.price && q.signedIn === false && q.secondCourse === null);
env.ACCOUNTS = { async fetch() { throw new Error('accounts down'); } };
q = await quoteFor(secondId, 'sid=pat');
check('accounts unreachable: full price, never an error', Number(q.items?.[0]?.value) === second.price && q.secondCourse === null, JSON.stringify(q));
env.ACCOUNTS = { async fetch(r) { const u = PEOPLE[r.headers.get('Cookie') || '']; return u ? new Response(JSON.stringify({ user: u })) : new Response('{}', { status: 401 }); } };

/* ------------------------------------------------------------ the session */
let res = await buy(secondId, 'sid=pat');
let s = sessions.pop();
check('Stripe is asked for the second-course price', res.status === 200 && s.get('line_items[0][price_data][unit_amount]') === String(Math.round(fee * 100))
  && s.get('line_items[1][price_data][unit_amount]') === String(Math.round(second.kitCost * 100)), s && s.toString().slice(0, 300));
check('...marked as a second course, with no promotion code on top', s.get('metadata[second_course]') === '1' && s.get('allow_promotion_codes') === 'false'
  && s.get('payment_intent_data[metadata][second_course]') === '1');
check('...paid by the account that earned it', s.get('customer_email') === 'pat@example.ca');
res = await buy(secondId, null);
s = sessions.pop();
check('signed out, the checkout is as before: full price, codes allowed', s.get('line_items[0][price_data][unit_amount]') === String(Math.round(second.price * 100))
  && s.get('allow_promotion_codes') === 'true' && !s.get('metadata[second_course]') && !s.get('customer_email'));
res = await req('/api/checkout/session', { method: 'POST', headers: { 'content-type': 'application/json', Cookie: 'sid=pat' },
  body: JSON.stringify({ courseId: secondId, withKit: true, secondCourse: true, discount: 99 }) });
s = sessions.pop();
check('what the page sends never sets the price (a second course is decided here)', s.get('line_items[0][price_data][unit_amount]') === String(Math.round(fee * 100)));
res = await req('/api/checkout/session', { method: 'POST', headers: { 'content-type': 'application/json', Cookie: 'sid=new' },
  body: JSON.stringify({ courseId: secondId, withKit: true, secondCourse: true }) });
s = sessions.pop();
check('...nor gives it to someone who has not bought a course', s.get('line_items[0][price_data][unit_amount]') === String(Math.round(second.price * 100)));

/* ------------------------------------------------------------ the webhook */
const totalCents = Math.round((sub + tax) * 100);
const session = {
  id: 'cs_test_SC0000000001', object: 'checkout.session', livemode: false, created: 1796200000,
  status: 'complete', payment_status: 'paid', payment_intent: 'pi_test_SC1',
  currency: 'cad', amount_subtotal: Math.round(sub * 100), amount_total: totalCents, total_details: { amount_tax: Math.round(tax * 100), amount_discount: 0 },
  customer_details: { name: 'Pat Test', email: 'pat@example.ca' },
  metadata: { course_id: secondId, with_kit: '1', location_id: '', second_course: '1', items: `Course fee:${fee.toFixed(2)}|Kit:${second.kitCost.toFixed(2)}` },
};
const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: session } });
const t = Math.floor(Date.now() / 1000);
const sig = createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
errors.length = 0;
res = await req('/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig}`, 'content-type': 'application/json' }, body });
await Promise.all(waits);
const row = await db.prepare('SELECT * FROM enrolments WHERE stripe_session_id = ?').bind(session.id).first();
check('the paid second course is recorded at what was paid', res.status === 200 && row?.stage === 'paid' && row?.total === money(sub + tax), JSON.stringify(row));
check('...and the price check agrees with it (no mismatch logged)', !errors.some((e) => /price list says/.test(e)), errors.join(' | '));
/* The check is real: the same discounted total on a session NOT priced as a
   second course is flagged. */
const plain = { ...session, id: 'cs_test_SC0000000002', payment_intent: 'pi_test_SC2', metadata: { ...session.metadata, second_course: undefined } };
const body2 = JSON.stringify({ type: 'checkout.session.completed', data: { object: plain } });
const sig2 = createHmac('sha256', SECRET).update(`${t}.${body2}`).digest('hex');
errors.length = 0;
await req('/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig2}`, 'content-type': 'application/json' }, body: body2 });
await Promise.all(waits);
check('...while the same total without the second-course mark is flagged', errors.some((e) => /price list says/.test(e)), errors.join(' | '));

console.error = realError;
console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
