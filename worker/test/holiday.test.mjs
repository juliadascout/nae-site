/* 12 days of Christmas, Days 1 and 12 (content/holiday.json, worker/holiday.js):
   through the Worker's front door with Stripe stubbed. What the page is told,
   what Stripe is asked to charge (no code on top, kit full price), the
   windows, that the multi-course discount is weighed against the deal, that a
   course over the cap still books a call, and that the webhook accepts a sale
   made inside the window even when it arrives after. Synthetic people only. */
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
const { holidayDeal } = await import('../holiday.js');

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 260) + ']' : ''}`)); };
const r2 = (n) => Math.round(n * 100) / 100;

const day1 = prices.holiday.deals.find((d) => d.day === 1);
const day12 = prices.holiday.deals.find((d) => d.day === 12);
const MAKEUP = day12.courseId;
const at = (iso) => { Date.now = () => Date.parse(iso); };
const realNow = Date.now;

/* Courses with a kit that can be bought online, and one over the cap. */
const kitted = Object.entries(prices.courses).find(([, c]) => c.hasKit && c.kitCost > 0 && c.price >= 400 && c.price < prices.cap && !c.capAck);
const capped = Object.entries(prices.courses).find(([, c]) => c.price >= prices.cap && !c.capAck);

const sessions = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.endsWith('/v1/checkout/sessions') && init.method === 'POST') {
    sessions.push(new URLSearchParams(init.body));
    return new Response(JSON.stringify({ id: 'cs_test_XM0000000001', url: 'https://checkout.stripe.com/c/pay/cs_test_XM0000000001' }), { status: 200 });
  }
  if (u.includes('/v1/tax_rates/')) return new Response(JSON.stringify({ id: 'txr_test_hst', percentage: 13, inclusive: false, active: true }), { status: 200 });
  throw new Error('unexpected fetch ' + u);
};
const SECRET = 'whsec_test_secret';
const errors = [];
console.error = (...a) => { errors.push(a.join(' ')); };
const waits = [];
const env = {
  CHECKOUT_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_abc123', STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_HST_RATE: 'txr_test_hst',
  ENROLMENTS: makeDb(SCHEMA), ACCOUNTS: { async fetch() { return new Response('{}', { status: 401 }); } },
  NOTIFY: { async enrolment() { return { student: 'sent', admins: 1 }; }, async enquiry() { return {}; } },
  ASSETS: { fetch: () => new Response('asset') },
};
const ctx = { waitUntil: (p) => waits.push(p) };
const req = (path, init = {}) => worker.fetch(new Request('https://beautycourse.ca' + path, init), env, ctx);
const quoteFor = async (id, kit = false) => (await req(`/api/checkout/quote?courseId=${id}&kit=${kit ? 1 : 0}`)).json();
const buy = (id, kit = false) => req('/api/checkout/session', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ courseId: id, withKit: kit, locationId: '', returnPath: '/courses/' }) });

/* ------------------------------------------------------------ the windows */
check('Day 1 runs from launch to the end of December 8, Ontario time', day1.off === 100 && day1.ends === '2026-12-09T05:00:00Z');
check('Day 12 is Makeup Artist Training at $1,500 until the end of January 30', day12.price === 1500 && day12.ends === '2027-01-31T05:00:00Z'
  && prices.courses[MAKEUP].name === 'Makeup Artist Training (on Other)');
check('before the 12 days: no deal', holidayDeal(prices, kitted[0], Date.parse('2026-12-07T04:59:59Z')) === null);
check('Dec 8, 11:59 pm Ontario: Day 1 still on', holidayDeal(prices, kitted[0], Date.parse('2026-12-09T04:59:59Z'))?.day === 1);
check('Dec 9: Day 1 over', holidayDeal(prices, kitted[0], Date.parse('2026-12-09T05:00:00Z')) === null);
check('Jan 30, 11:59 pm: Day 12 still on', holidayDeal(prices, MAKEUP, Date.parse('2027-01-31T04:59:59Z'))?.price === 1500);
check('Jan 31: Day 12 over', holidayDeal(prices, MAKEUP, Date.parse('2027-01-31T05:00:00Z')) === null);
check('deals never stack: the makeup course is $1,500 on Day 1, not $1,400', holidayDeal(prices, MAKEUP, Date.parse('2026-12-08T15:00:00Z'))?.price === 1500);

/* ------------------------------------------------------------ Day 1 at checkout */
at('2026-12-08T15:00:00Z');
const [kid, kc] = kitted;
let q = await quoteFor(kid, true);
check('Day 1: $100 off the course fee, named on the line', Number(q.items?.[0]?.value) === kc.price - 100 && /12 days of Christmas, Day 1/.test(q.items?.[0]?.name), JSON.stringify(q));
check('...the kit is full price', Number(q.items?.[1]?.value) === kc.kitCost);
check('...HST on what is left', Number(q.tax) === Math.round((kc.price - 100 + kc.kitCost) * 13) / 100);
check('...the page is told the deal', q.deal?.day === 1 && q.deal?.saved === 100 && q.deal?.regular === kc.price && q.secondCourse === null, JSON.stringify(q.deal));
let r = await buy(kid, true);
let s = sessions.at(-1);
check('...Stripe is asked for the Day 1 price', r.status === 200 && s.get('line_items[0][price_data][unit_amount]') === String((kc.price - 100) * 100), s && s.toString().slice(0, 300));
check('...no promotion code on top', s.get('allow_promotion_codes') === 'false');
check('...the session says which deal', s.get('metadata[deal]') === day1.id);
q = await quoteFor(capped[0]);
check('a course over the online cap still books a call on Day 1', q.error || q.items === undefined, JSON.stringify(q));

/* ------------------------------------------------------------ Day 12 */
at('2027-01-15T15:00:00Z');
q = await quoteFor(MAKEUP);
check('Day 12: Makeup Artist Training at $1,500', Number(q.items?.[0]?.value) === 1500 && q.deal?.day === 12 && q.deal?.regular === prices.courses[MAKEUP].price, JSON.stringify(q));
q = await quoteFor(kid, true);
check('Day 12 only touches the makeup course', Number(q.items?.[0]?.value) === kc.price && q.deal === null);
r = await buy(kid, true);
check('...and other courses take a promotion code as before', sessions.at(-1).get('allow_promotion_codes') === 'true' && !sessions.at(-1).get('metadata[deal]'));
await buy(MAKEUP);
s = sessions.at(-1);

/* The sale made on Jan 15 arrives through the webhook after Day 12 ended:
   it is checked against the price at the time it was made. */
at('2027-02-02T15:00:00Z');
q = await quoteFor(MAKEUP);
check('after January 30 the makeup course is back to its regular price', Number(q.items?.[0]?.value) === prices.courses[MAKEUP].price && q.deal === null);
const md = Object.fromEntries([...s.entries()].filter(([k]) => k.startsWith('metadata[')).map(([k, v]) => [k.slice(9, -1), v]));
const sub = 1500, tax = r2(sub * 0.13);
const obj = { id: 'cs_test_XMPAID000001', object: 'checkout.session', livemode: false, created: Math.floor(Date.parse('2027-01-15T15:00:00Z') / 1000),
  status: 'complete', payment_status: 'paid', payment_intent: 'pi_test_xm1', currency: 'cad', amount_subtotal: sub * 100,
  amount_total: Math.round((sub + tax) * 100), total_details: { amount_tax: Math.round(tax * 100), amount_discount: 0 },
  customer_details: { name: 'Test Buyer', email: 'buyer@example.ca' }, metadata: md };
const body = JSON.stringify({ type: 'checkout.session.completed', data: { object: obj } });
const t = Math.floor(Date.now() / 1000);
const sig = createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
errors.length = 0;
r = await req('/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig}`, 'content-type': 'application/json' }, body });
await Promise.all(waits);
check('the webhook records a Day 12 sale that arrives after the end', r.status === 200);
check('...with no price mismatch logged', !errors.some((e) => /price list says/.test(e)), errors.join(' | '));
Date.now = realNow;

/* ------------------------------------------------- December Holiday Sale */
/* Isha's list (11 Dec) and the 12 Dec email: a set price per course until
   December 31, named by its label rather than a day, priced like Day 12. */
const sale = prices.holiday.deals.filter((d) => d.label === 'December Holiday Sale');
check('the sale covers its courses, each below its regular price', sale.length === 13
  && sale.every((d) => d.price > 0 && d.price < prices.courses[d.courseId].price), sale.length);
check('...and ends at the end of December 31, Ontario time', sale.every((d) => d.ends === '2027-01-01T05:00:00Z' && !d.day));
const FACIAL = 'crs-facial-training';
at('2026-12-20T15:00:00Z');
q = await quoteFor(FACIAL, true);
check('Facial Training is $500 in the sale, kit at full price', Number(q.items?.[0]?.value) === 500
  && Number(q.items?.[1]?.value) === prices.courses[FACIAL].kitCost && q.deal?.label === 'December Holiday Sale', JSON.stringify(q));
check('...and the line says the sale, not a day', /December Holiday Sale/.test(q.items?.[0]?.name || ''), q.items?.[0]?.name);
r = await buy(FACIAL);
check('...no promotion code on top', sessions.at(-1).get('allow_promotion_codes') === 'false' && sessions.at(-1).get('metadata[deal]') === 'dec-sale-facial');
at('2027-01-01T05:00:00Z');
q = await quoteFor(FACIAL);
check('January 1: Facial Training is back to its regular price', Number(q.items?.[0]?.value) === prices.courses[FACIAL].price && q.deal === null);
Date.now = realNow;

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
