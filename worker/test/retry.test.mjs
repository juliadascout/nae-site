/* withRetry (retry.js): passing D1 errors are tried again, anything else is not. */
import { withRetry, isPassingD1Error } from '../retry.js';

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 200) + ']' : ''}`)); };
const nap = async () => {};
const lost = () => new Error('D1_ERROR: Network connection lost.');

check('network loss counts as passing', isPassingD1Error(lost()));
check('a syntax error does not', !isPassingD1Error(new Error('D1_ERROR: near "SELEC": syntax error')));

let n = 0;
let r = await withRetry(async () => { n++; if (n < 3) throw lost(); return 'ok'; }, { sleep: nap });
check('succeeds on the third try', r === 'ok' && n === 3, n);

n = 0;
let err;
try { await withRetry(async () => { n++; throw lost(); }, { sleep: nap }); } catch (e) { err = e; }
check('gives up after three tries', n === 3 && err && /Network connection lost/.test(err.message), n);

n = 0; err = null;
try { await withRetry(async () => { n++; throw new Error('Not allowed'); }, { sleep: nap }); } catch (e) { err = e; }
check('other errors are not retried', n === 1 && err && err.message === 'Not allowed', n);

n = 0;
r = await withRetry(async () => { n++; return 7; }, { sleep: nap });
check('a call that works runs once', r === 7 && n === 1);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
