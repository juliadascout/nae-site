/* Applications to teach (instructors.js): what is kept, what is refused,
   what robots get, the hourly limit, the purge, and what the apps' Worker is
   asked to send. A fake NOTIFY binding stands in for it. Synthetic people
   only. */
import { makeDb, SCHEMA } from './d1-shim.mjs';
import { handleTeach, TEACH_PATH } from '../instructors.js';

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 200) + ']' : ''}`)); };

const CATALOGUE = {
  courses: { 'crs-a': { name: 'Course A' }, 'crs-b': { name: 'Course B' }, 'crs-c': { name: 'Course C' } },
  studios: { 'loc-x': { name: 'Studio X' }, 'loc-y': { name: 'Studio Y' } },
  site: 'https://site.example',
  seller: { name: 'National Association of Estheticians Inc.', address: '1 Test St, Testville, ON A1A 1A1', phone: '555-010-0199', email: 'office@example.com' },
};
let told, waits, env;
function fresh({ notify } = {}) {
  told = []; waits = [];
  env = {
    ENROLMENTS: makeDb(SCHEMA),
    NOTIFY: notify === undefined
      ? { async instructor(a) { told.push(a); return { admins: 2, receipt: 'sent' }; } }
      : notify,
  };
}
const ctx = { waitUntil: (p) => waits.push(p) };
const GOOD = {
  name: 'Sam Example', email: 'Sam@Inbox.Example.ca', phone: '555-010-0123',
  diploma: 'yes', trained: 'Esthetics, Sample College, 2019', years: '5 to 10 years', clients: 'yes',
  taught: 'Yes, at a school or college', taughtWhere: 'Sample College',
  courses: { 'crs-a': 'now', 'crs-b': 'learn', 'crs-c': 'no', 'crs-nope': 'now', 'crs-bad': 'expert' },
  studios: ['loc-y', 'loc-x', 'loc-y', 'loc-zz'], hours: '5 to 10 hours', notice: 'About a week',
  unavailable: 'Tuesdays after 3 PM', blocks: 'yes', contractor: 'yes', format: 'yes', noncompete: 'No',
  link: '@sample', website: '', elapsed: 20000,
};
async function apply(body, { ip = '198.51.100.7', raw } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (ip) headers['CF-Connecting-IP'] = ip;
  const res = await handleTeach(new Request('https://site.example' + TEACH_PATH, {
    method: 'POST', headers, body: raw !== undefined ? raw : JSON.stringify(body),
  }), env, ctx, CATALOGUE);
  return { status: res.status, body: await res.json() };
}
const rows = () => env.ENROLMENTS.prepare('SELECT * FROM instructor_applications ORDER BY created_at').all().then((r) => r.results);

/* ------------------------------------------------------------ an application */
fresh();
let r = await apply(GOOD);
check('an application is accepted', r.status === 200 && r.body.ok === true, JSON.stringify(r));
let all = await rows();
check('it is kept', all.length === 1);
const a = all[0];
check('...with the contact details', a.name === 'Sam Example' && a.email === 'sam@inbox.example.ca' && a.phone === '555-010-0123');
check('...the training and experience', a.diploma === 'yes' && a.trained.startsWith('Esthetics') && a.years === '5 to 10 years'
  && a.clients === 'yes' && a.taught === 'Yes, at a school or college' && a.taught_where === 'Sample College');
check('...only real courses with real answers, "no" left out', a.courses === JSON.stringify({ 'crs-a': 'now', 'crs-b': 'learn' }), a.courses);
check('...only real studios, each once', a.studios === JSON.stringify(['loc-y', 'loc-x']), a.studios);
check('...the where and when', a.hours === '5 to 10 hours' && a.notice === 'About a week' && a.unavailable === 'Tuesdays after 3 PM' && a.blocks === 'yes');
check('...the arrangement', a.contractor === 'yes' && a.format === 'yes' && a.noncompete === 'No' && a.link === '@sample');
check('...as new, with the network address for the hourly limit', a.stage === 'new' && a.ip === '198.51.100.7');
await Promise.all(waits);
check('the apps are asked to email, once, after the answer', told.length === 1 && waits.length === 1);
check('...with course names grouped by answer', JSON.stringify(told[0].now) === '["Course A"]'
  && JSON.stringify(told[0].learn) === '["Course B"]' && told[0].prep.length === 0, JSON.stringify(told[0]));
check('...studios by name', JSON.stringify(told[0].studios) === '["Studio Y","Studio X"]');
check('...and the seller for the receipt', told[0].seller.address === CATALOGUE.seller.address && told[0].site === 'https://site.example');
check('...and no network address', !('ip' in told[0]));
check('not a lead: nothing is written to leads', (await env.ENROLMENTS.prepare('SELECT COUNT(*) AS n FROM leads').first()).n === 0);

/* ------------------------------------------------------------ refused */
const without = (k, v) => ({ ...GOOD, [k]: v });
for (const [k, v, field] of [
  ['name', '', 'name'], ['email', 'not-an-address', 'email'], ['phone', 'call me', 'phone'],
  ['diploma', 'maybe', 'diploma'], ['trained', '', 'trained'], ['years', 'forever', 'years'],
  ['clients', '', 'clients'], ['taught', '', 'taught'], ['courses', { 'crs-a': 'no' }, 'courses'],
  ['studios', ['loc-zz'], 'studios'], ['hours', '', 'hours'], ['blocks', '', 'blocks'], ['notice', '', 'notice'],
  ['contractor', '', 'contractor'], ['format', '', 'format'], ['noncompete', 'Perhaps', 'noncompete'],
]) {
  fresh();
  r = await apply(without(k, v));
  check(`refused without a good ${k}`, r.status === 400 && r.body.field === field, JSON.stringify(r));
}
fresh();
check('nothing is kept from a refused application', (await apply(without('name', ''))) && (await rows()).length === 0);
r = await apply(null, { raw: 'not json' });
check('not JSON: refused', r.status === 400);

/* ------------------------------------------------------------ robots */
fresh();
r = await apply({ ...GOOD, website: 'http://spam.example' });
check('a filled hidden field is thanked and dropped', r.status === 200 && (await rows()).length === 0 && told.length === 0);
r = await apply({ ...GOOD, elapsed: 900 });
check('a form sent in under a few seconds is thanked and dropped', r.status === 200 && (await rows()).length === 0);

/* ------------------------------------------------------------ limits and purge */
fresh();
for (let i = 0; i < 3; i++) await apply(GOOD);
r = await apply(GOOD);
check('a fourth from one address in an hour is refused', r.status === 429 && (await rows()).length === 3);
fresh();
const old = new Date(Date.now() - 400 * 86400e3).toISOString();
const day = new Date(Date.now() - 2 * 86400e3).toISOString();
const ins = (id, at) => env.ENROLMENTS.prepare(
  `INSERT INTO instructor_applications (id, created_at, name, email, phone, diploma, trained, years, clients, taught,
     courses, studios, hours, blocks, notice, contractor, format, noncompete, ip, stage_since)
   VALUES (?, ?, 'Old', 'o@example.com', '555-010-0000', 'yes', 'x', '2 to 5 years', 'yes', 'No, not yet',
     '{}', '[]', 'Under 5 hours', 'yes', 'A few days', 'yes', 'yes', 'No', '203.0.113.9', ?)`).bind(id, at, at).run();
await ins('old', old); await ins('recent', day);
await apply(GOOD);
all = await rows();
check('an application over a year old is deleted', !all.some((x) => x.id === 'old'));
check('a network address over a day old is cleared', all.find((x) => x.id === 'recent')?.ip === null);

/* ------------------------------------------------------------ email trouble */
fresh({ notify: { async instructor() { throw new Error('down'); } } });
r = await apply(GOOD);
await Promise.all(waits);
check('the application stands when the email fails', r.status === 200 && (await rows()).length === 1);
fresh({ notify: null });
r = await apply(GOOD);
check('...and when there is no NOTIFY binding', r.status === 200 && (await rows()).length === 1);
fresh();
env.ENROLMENTS = null;
r = await apply(GOOD);
check('no database: a clear refusal', r.status === 503);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
