/* Black Friday 2026 is over (it ended December 2; its last workshop ran
   December 15). What is left of it: /black-friday/ sends old links and posts
   to the dated workshops on /classes/ for good, with their query string, and
   none of its offers can be bought. The machinery it built (blackfriday.js)
   now sells only the prescheduled workshops (classes-offer.test.mjs). */
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';

registerHooks({
  load(url, context, next) {
    if (url.endsWith('.json')) {
      return { format: 'module', source: `export default ${readFileSync(new URL(url), 'utf8')};`, shortCircuit: true };
    }
    return next(url, context);
  },
});
const { default: worker } = await import('../index.js');
const { findOffer, offerQuote, offerPath } = await import('../blackfriday.js');
const prices = JSON.parse(readFileSync(new URL('../prices.json', import.meta.url), 'utf8'));
Date.now = () => Date.parse('2026-12-16T12:00:00-05:00');
let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 260) + ']' : ''}`)); };

globalThis.fetch = async (url) => { throw new Error('unexpected fetch ' + url); };
const env = { CHECKOUT_ENABLED: 'true', ASSETS: { fetch: () => new Response('asset') } };
const req = (path) => worker.fetch(new Request('https://beautycourse.ca' + path), env, { waitUntil() {} });

check('the price list has no Black Friday offers left', !('blackFriday' in prices));
check('...so an old offer id is unknown', findOffer(prices, 'bf-sugaring') === null
  && offerQuote(prices, 'bf-sugaring', 'loc-stc', false).error === 'Unknown offer');
check('every offer comes back to the classes page', offerPath({}) === '/classes/');

for (const path of ['/black-friday/', '/black-friday', '/black-friday/index.html']) {
  const res = await req(path);
  check(`${path} moves to /classes/ for good`, res.status === 301 && res.headers.get('location') === 'https://beautycourse.ca/classes/',
    res.status + ' ' + res.headers.get('location'));
}
let res = await req('/black-friday/?utm_source=instagram');
check('...keeping the campaign tags', res.status === 301 && res.headers.get('location') === 'https://beautycourse.ca/classes/?utm_source=instagram', res.headers.get('location'));
res = await req('/black-friday/?paid=cs_test_X');
check('...and a returning buyer lands on /classes/ too', res.status === 301 && res.headers.get('location') === 'https://beautycourse.ca/classes/?paid=cs_test_X');
res = await req('/black-friday-deals/');
check('a page that only starts the same is not caught', res.status === 200);

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
