/* public/_redirects (written by build/build.py from content/redirects.csv and
   the moved course pages): an old address answers with or without its closing
   slash. Most rules end in "/", and the bare form (/scholarship) used to be a
   404. Reads the committed build output, so run the build first. */
import { readFileSync } from 'node:fs';

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 260) + ']' : ''}`)); };

const rules = readFileSync(new URL('../../public/_redirects', import.meta.url), 'utf8')
  .split('\n').filter((l) => l.trim() && !l.startsWith('#')).map((l) => l.trim().split(/\s+/));
const byFrom = new Map(rules.map(([from, to, status]) => [from, { to, status }]));

check('the file has rules, each "from to status"', rules.length > 100 && rules.every((r) => r.length === 3 && r[0].startsWith('/') && /^30[1278]$/.test(r[2])));
const dup = rules.map((r) => r[0]).filter((f, i, all) => all.indexOf(f) !== i);
check('no address is listed twice', dup.length === 0, dup.join(', '));

const slashed = rules.filter(([from]) => from.length > 1 && from.endsWith('/'));
check('there are slash rules to check', slashed.length > 50, slashed.length);
const noTwin = slashed.filter(([from]) => !byFrom.has(from.slice(0, -1))).map((r) => r[0]);
check('every rule ending in "/" has its bare twin', noTwin.length === 0, noTwin.slice(0, 5).join(', '));
const differs = slashed.filter(([from, to, status]) => { const t = byFrom.get(from.slice(0, -1)); return t && (t.to !== to || t.status !== status); }).map((r) => r[0]);
check('...with the same target and status', differs.length === 0, differs.slice(0, 5).join(', '));
check('"/" itself gets no twin', !byFrom.has('') && !rules.some((r) => r[0] === ''));

check('/scholarship and /scholarship/ answer alike (target unchanged)',
  byFrom.has('/scholarship') && byFrom.get('/scholarship').to === byFrom.get('/scholarship/').to && byFrom.get('/scholarship/').to === '/courses/');
check('a bare legacy course address redirects too',
  byFrom.has('/makeup-artist-training-course') && byFrom.get('/makeup-artist-training-course').status === '301');

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
