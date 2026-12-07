/* Two or more courses: 20% off the total spend on course fees, the first
   course's share credited on the next checkout (worker/secondcourse.js;
   Kalleigh to a student and Jules, 2 Dec 2026). Through the Worker's front
   door, with Stripe and the accounts Worker stubbed: who gets it, what the
   page is told, what Stripe is asked to charge, that the credit is given once
   and carried over when a course is too cheap to take all of it, and that
   the webhook accepts the total. Synthetic people only. */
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

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 260) + ']' : ''}`)); };
const r2 = (n) => Math.round(n * 100) / 100;
const cents = (n) => String(Math.round(n * 100));

/* Courses that can be bought online with a kit: three ordinary ones, one dear
   and one cheap (the dear one's credit is more than the cheap one can take). */
const sellable = Object.entries(prices.courses).filter(([, c]) => c.hasKit && c.kitCost > 0 && (c.price < prices.cap || c.capAck))
  .sort((a, b) => a[1].price - b[1].price);
const cheap = sellable[0];                                   // e.g. Brow Mapping, $200
const dear = sellable[sellable.length - 1];                  // e.g. a $1,500 master course
const mids = sellable.filter(([, c]) => c.price >= 400 && c.price <= 1000);
const [A, B, C] = [mids[0], mids[1], mids[2]];
const P = (x) => x[1].price, K = (x) => x[1].kitCost;

/* ------------------------------------------------- Stripe and accounts, stubbed */
const sessions = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.endsWith('/v1/checkout/sessions') && init.method === 'POST') {
    sessions.push(new URLSearchParams(init.body));
    return new Response(JSON.stringify({ id: 'cs_test_MC0000000001', url: 'https://checkout.stripe.com/c/pay/cs_test_MC0000000001' }), { status: 200 });
  }
  if (u.includes('/v1/tax_rates/')) return new Response(JSON.stringify({ id: 'txr_test_hst', percentage: 13, inclusive: false, active: true }), { status: 200 });
  throw new Error('unexpected fetch ' + u);
};
const PEOPLE = {
  'sid=pat': { email: 'Pat@Example.ca', emailVerified: true },      // bought course A on the site
  'sid=kim': { email: 'kim@example.ca', emailVerified: true },      // paid A in person, recorded in Students
  'sid=big': { email: 'big@example.ca', emailVerified: true },      // bought the dear course on the site
  'sid=bf': { email: 'bf@example.ca', emailVerified: true },        // only a Black Friday workshop
  'sid=pp': { email: 'pp@example.ca', emailVerified: true },        // only an old PayPal record
  'sid=new': { email: 'new@example.ca', emailVerified: true },      // nothing paid yet
  'sid=unc': { email: 'unc@example.ca', emailVerified: false },     // bought, email not confirmed
};
const accounts = { async fetch(r) {
  const u = PEOPLE[r.headers.get('Cookie') || ''];
  return u ? new Response(JSON.stringify({ user: u }), { status: 200 }) : new Response('{}', { status: 401 });
} };
const SECRET = 'whsec_test_secret';
const waits = [];
const errors = [];
const realError = console.error;
console.error = (...a) => { errors.push(a.join(' ')); };
const env = {
  CHECKOUT_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_abc123', STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_HST_RATE: 'txr_test_hst',
  ENROLMENTS: makeDb(SCHEMA), ACCOUNTS: accounts,
  NOTIFY: { async enrolment() { return { student: 'sent', admins: 1 }; }, async enquiry() { return {}; } },
  ASSETS: { fetch: () => new Response('asset') },
};
const ctx = { waitUntil: (p) => waits.push(p) };
const req = (path, init = {}) => worker.fetch(new Request('https://beautycourse.ca' + path, init), env, ctx);
const as = (who) => (who ? { Cookie: who } : {});
const quoteFor = async (x, who, kit = true) => (await req(`/api/checkout/quote?courseId=${x[0]}&kit=${kit ? 1 : 0}`, { headers: as(who) })).json();
const buy = (x, who, extra = {}) => req('/api/checkout/session', { method: 'POST', headers: { 'content-type': 'application/json', ...as(who) },
  body: JSON.stringify({ courseId: x[0], withKit: true, locationId: '', returnPath: '/courses/', ...extra }) });

const db = env.ENROLMENTS;
let n = 0;
const enrol = (email, x, courseName = 'Course', provider = 'stripe', stage = 'paid') => db.prepare(
  `INSERT INTO enrolments (id, created_at, course_id, course_name, payer_email, stage, stage_since, provider, subtotal, with_kit)
   VALUES (?, '2026-11-20T10:00:00Z', ?, ?, ?, ?, '2026-11-20T10:00:00Z', ?, ?, 0)`).bind('e' + (++n), x[0], courseName, email, stage, provider, P(x)).run();
await enrol('pat@example.ca', A);
await enrol('big@example.ca', dear);
await enrol('bf@example.ca', A, 'Basic Body Waxing (Black Friday workshop)');
await enrol('pp@example.ca', A, 'Course', 'paypal');
await enrol('unc@example.ca', A);
await enrol('new@example.ca', A, 'Course', 'stripe', 'payment pending');
/* The Students app's own record of a course paid in person (nae-inc). */
await db.prepare(`CREATE TABLE IF NOT EXISTS student_courses (id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, course_id TEXT, status TEXT NOT NULL, paid TEXT NOT NULL)`).run();
await db.prepare(`INSERT INTO leads (id, created_at, updated_at, email, source, stage, stage_since) VALUES ('l-kim', 'x', 'x', 'kim@example.ca', 'import', 'enrolled', 'x')`).run();
await db.prepare(`INSERT INTO student_courses (id, lead_id, course_id, status, paid) VALUES ('sc1', 'l-kim', ?, 'completed', 'yes')`).bind(A[0]).run();

/* A paid session for `who`, through the signed webhook, as Stripe would send it. */
let sid = 0;
async function pay(who, s) {
  const md = Object.fromEntries([...s.entries()].filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v]));
  const sub = r2((Number(s.get('line_items[0][price_data][unit_amount]')) + Number(s.get('line_items[1][price_data][unit_amount]') || 0)) / 100);
  const tax = Math.round(sub * 13) / 100;
  const id = `cs_test_MCPAID${String(++sid).padStart(6, '0')}`;
  const obj = { id, object: 'checkout.session', livemode: false, created: 1796200000, status: 'complete', payment_status: 'paid', payment_intent: 'pi_test_mc' + sid,
    currency: 'cad', amount_subtotal: Math.round(sub * 100), amount_total: Math.round((sub + tax) * 100), total_details: { amount_tax: Math.round(tax * 100), amount_discount: 0 },
    customer_details: { name: 'Test Buyer', email: PEOPLE[who].email.toLowerCase() }, metadata: md };
  const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: obj } });
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
  const res = await req('/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig}`, 'content-type': 'application/json' }, body });
  await Promise.all(waits); waits.length = 0;
  return { res, id, sub, tax };
}

/* ------------------------------------------------------------ the quote */
const offB = r2(P(B) * 0.2), creditA = r2(P(A) * 0.2), feeB = r2(P(B) - offB - creditA);
let q = await quoteFor(B, 'sid=pat');
check('second course: 20% off this fee, plus 20% of the first course back', Number(q.items?.[0]?.value) === feeB && /20% multi-course discount/.test(q.items?.[0]?.name), JSON.stringify(q));
check('...so both course fees together cost 20% less', r2(P(A) + Number(q.items?.[0]?.value)) === r2((P(A) + P(B)) * 0.8));
check('...the kit is full price', Number(q.items?.[1]?.value) === K(B));
check('...HST on what is left, and the total adds up', Number(q.subtotal) === r2(feeB + K(B)) && Number(q.tax) === Math.round((feeB + K(B)) * 13) / 100, JSON.stringify(q));
check('...and the page is told the parts', Number(q.secondCourse?.off) === offB && Number(q.secondCourse?.credit) === creditA && Number(q.secondCourse?.saved) === r2(offB + creditA) && q.signedIn === true, JSON.stringify(q.secondCourse));
q = await quoteFor(A, 'sid=pat');
check('buying the same course again is full price', Number(q.items?.[0]?.value) === P(A) && q.secondCourse === null);
q = await quoteFor(B, 'sid=kim');
check('a course paid in person and recorded in Students counts, credit included', Number(q.secondCourse?.credit) === creditA && Number(q.items?.[0]?.value) === feeB, JSON.stringify(q.secondCourse));
for (const [who, what] of [['sid=bf', 'a Black Friday workshop alone'], ['sid=pp', 'an old PayPal record'], ['sid=new', 'a payment still pending'],
  ['sid=unc', 'an unconfirmed email address']]) {
  q = await quoteFor(B, who);
  check(`no discount with ${what}`, Number(q.items?.[0]?.value) === P(B) && q.secondCourse === null && q.signedIn === true, JSON.stringify(q));
}
q = await quoteFor(B, null);
check('signed out: full price, and the page knows to suggest signing in', Number(q.items?.[0]?.value) === P(B) && q.signedIn === false && q.secondCourse === null);
env.ACCOUNTS = { async fetch() { throw new Error('accounts down'); } };
q = await quoteFor(B, 'sid=pat');
check('accounts unreachable: full price, never an error', Number(q.items?.[0]?.value) === P(B) && q.secondCourse === null, JSON.stringify(q));
env.ACCOUNTS = accounts;

/* ------------------------------------------------------------ the session */
let res = await buy(B, 'sid=pat', { secondCourse: true, discount: 99, credit: 500 });
let s = sessions.pop();
check('Stripe is asked for the multi-course price (and nothing the page sent changes it)', res.status === 200
  && s.get('line_items[0][price_data][unit_amount]') === cents(feeB) && s.get('line_items[1][price_data][unit_amount]') === cents(K(B)), s && s.toString().slice(0, 300));
check('...marked as multi-course with the credit used, no promotion code on top', s.get('metadata[second_course]') === '1'
  && Number(s.get('metadata[credit]')) === creditA && s.get('allow_promotion_codes') === 'false' && s.get('payment_intent_data[metadata][second_course]') === '1');
check('...paid by the account that earned it', s.get('customer_email') === 'pat@example.ca');
await buy(B, null);
let plain = sessions.pop();
check('signed out, the checkout is as before: full price, codes allowed', plain.get('line_items[0][price_data][unit_amount]') === cents(P(B))
  && plain.get('allow_promotion_codes') === 'true' && !plain.get('metadata[second_course]') && !plain.get('customer_email'));
await buy(B, 'sid=new', { secondCourse: true });
check('asking for it gets nothing without a course bought', sessions.pop().get('line_items[0][price_data][unit_amount]') === cents(P(B)));

/* ------------------------------------------------------------ the webhook, and the credit given once */
errors.length = 0;
let paid = await pay('sid=pat', s);
let row = await db.prepare('SELECT * FROM enrolments WHERE stripe_session_id = ?').bind(paid.id).first();
check('the multi-course sale is recorded as paid, marked as such', paid.res.status === 200 && row?.stage === 'paid' && row?.source === 'checkout-multi' && row?.subtotal === paid.sub, JSON.stringify(row));
check('...and the price check agrees with it (no mismatch logged)', !errors.some((e) => /price list says/.test(e)), errors.join(' | '));
const forged = new URLSearchParams(s); forged.delete('metadata[second_course]'); forged.delete('metadata[credit]');
errors.length = 0;
const fake = await pay('sid=pat', forged);
check('...while the same total on a sale not priced that way is flagged', errors.some((e) => /price list says/.test(e)), errors.join(' | '));
await db.prepare('DELETE FROM enrolments WHERE stripe_session_id = ?').bind(fake.id).run();   // it was only a check
q = await quoteFor(C, 'sid=pat');
check('third course: 20% off, and no second credit for the first course', Number(q.items?.[0]?.value) === r2(P(C) * 0.8) && Number(q.secondCourse?.credit) === 0, JSON.stringify(q.secondCourse));

/* A dear first course and a cheap second: the credit is more than the cheap
   course fee can take, so the line is $0 and the rest carries over. */
const owedBig = r2(P(dear) * 0.2), roomCheap = r2(P(cheap) * 0.8);
q = await quoteFor(cheap, 'sid=big');
check('a credit bigger than the course fee takes it to $0, never below', owedBig > roomCheap && Number(q.items?.[0]?.value) === 0 && Number(q.secondCourse?.credit) === roomCheap, JSON.stringify(q));
await buy(cheap, 'sid=big'); s = sessions.pop();
paid = await pay('sid=big', s);
q = await quoteFor(A, 'sid=big');
check('...and what was left is taken off the next course', Number(q.secondCourse?.credit) === r2(owedBig - roomCheap) && Number(q.items?.[0]?.value) === r2(P(A) * 0.8 - (owedBig - roomCheap)), JSON.stringify(q.secondCourse));

console.error = realError;
console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
