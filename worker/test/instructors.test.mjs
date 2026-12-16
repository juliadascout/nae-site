/* Applications to teach (instructors.js): what is kept, what is refused,
   what robots get, the hourly limit, the purge, and what the apps' Worker is
   asked to send. A fake NOTIFY binding stands in for it. Synthetic people
   only. */
import { makeDb, SCHEMA } from './d1-shim.mjs';
import { handleTeach, handleApplied, bookingFor, TEACH_PATH } from '../instructors.js';

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 200) + ']' : ''}`)); };

const CATALOGUE = {
  courses: { 'crs-a': { name: 'Course A' }, 'crs-b': { name: 'Course B' }, 'crs-c': { name: 'Course C' } },
  studios: { 'loc-x': { name: 'Studio X' }, 'loc-y': { name: 'Studio Y' } },
  site: 'https://site.example',
  seller: { name: 'National Association of Estheticians Inc.', address: '1 Test St, Testville, ON A1A 1A1', phone: '555-010-0199', email: 'office@example.com' },
};
const CAREERS = { roles: { 'role-a': 'Role A' } };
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
  source: 'site', role: 'role-a', street: '701-5 Sample Pl', city: 'Testville', province: 'ON', postal: 'm3c3m8',
  resumeByEmail: false,
  name: 'Sam Example', email: 'Sam@Inbox.Example.ca', phone: '555-010-0123',
  diploma: 'yes', trained: 'Esthetics, 2-year program, 2019', years: '5 to 10 years', clients: 'yes',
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
  }), env, ctx, CATALOGUE, CAREERS);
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
check('...the role and which form', a.role === 'role-a' && a.source === 'site');
check('...the address, with the postal code tidied', a.street === '701-5 Sample Pl' && a.city === 'Testville' && a.province === 'ON' && a.postal === 'M3C 3M8', a.postal);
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
check('...the role by title and the address on one line', told[0].role === 'Role A' && told[0].address === '701-5 Sample Pl, Testville ON M3C 3M8', told[0].address);
check('not a lead: nothing is written to leads', (await env.ENROLMENTS.prepare('SELECT COUNT(*) AS n FROM leads').first()).n === 0);

/* ------------------------------------------------------------ refused */
const without = (k, v) => ({ ...GOOD, [k]: v });
for (const [k, v, field] of [
  ['role', 'role-zz', 'role'], ['street', '', 'street'], ['city', '', 'city'], ['province', 'XX', 'province'],
  ['postal', '12345', 'postal'], ['taughtWhere', '', 'taughtWhere'], ['unavailable', '', 'unavailable'], ['link', '', 'link'],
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
r = await apply({ ...GOOD, link: '', resumeByEmail: true });
check('a site applicant may promise the resume by email instead of a link', r.status === 200 && (await rows())[0].resume_by_email === 1, JSON.stringify(r));
fresh();
r = await apply({ ...GOOD, taught: 'No, not yet', taughtWhere: '' });
check('where they taught is not needed of somebody who has not', r.status === 200, JSON.stringify(r));
fresh();
r = await apply({ ...GOOD, source: 'indeed', link: '', resumeByEmail: false });
all = await rows();
check('an Indeed applicant needs no resume link (Indeed has it)', r.status === 200 && all[0].source === 'indeed' && all[0].link === null, JSON.stringify(r));
fresh();
r = await apply({ ...GOOD, role: 'general' });
check('"any instructor role" is accepted', r.status === 200 && (await rows())[0].role === 'general');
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
  `INSERT INTO instructor_applications (id, created_at, source, role, name, email, phone, street, city, province, postal,
     diploma, trained, years, clients, taught, courses, studios, hours, unavailable, blocks, notice, contractor, format,
     noncompete, ip, stage_since)
   VALUES (?, ?, 'site', 'general', 'Old', 'o@example.com', '555-010-0000', '1 Old St', 'Oldtown', 'ON', 'A1A 1A1',
     'yes', 'x', '2 to 5 years', 'yes', 'No, not yet', '{}', '[]', 'Under 5 hours', 'none', 'yes', 'A few days', 'yes', 'yes',
     'No', '203.0.113.9', ?)`).bind(id, at, at).run();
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


/* ------------------------------------------------ the account page asking */
fresh();
let acct = null;
env.ACCOUNTS = { async fetch() { return acct ? new Response(JSON.stringify({ user: acct }), { status: 200 }) : new Response('{}', { status: 401 }); } };
const CAREERS_B = { roles: { 'role-a': 'Role A' }, booking: 'https://calendar.example/book', subjects: { 'crs-a': 'lash', 'crs-b': 'lash', 'crs-c': 'nails' } };
const asked = async () => { const q = await handleApplied(new Request('https://site.example/api/account/application', { headers: { cookie: 's=1' } }), env, CAREERS_B); return { status: q.status, j: await q.json() }; };
let ap = await asked();
check('applied? not signed in: refused', ap.status === 401);
acct = { email: 'sam@inbox.example.ca', role: 'member', emailVerified: true };
ap = await asked();
check('applied? nothing sent yet: no', ap.status === 200 && ap.j.applied === false);
await apply(GOOD);
ap = await asked();
check('applied? after sending: yes, with the date and role, and no booking link for one course',
  ap.j.applied === true && !!ap.j.at && ap.j.role === 'Role A' && ap.j.booking === null && !('phone' in ap.j) && !('courses' in ap.j), JSON.stringify(ap.j));
await apply({ ...GOOD, courses: { 'crs-a': 'now', 'crs-c': 'prep' } });
ap = await asked();
check('applied? two courses in two subjects: the booking link too',
  ap.j.applied === true && ap.j.booking === 'https://calendar.example/book', JSON.stringify(ap.j));
acct = { ...acct, emailVerified: false };
ap = await asked();
check('applied? an unconfirmed address is not told', ap.j.applied === false);
acct = { ...acct, emailVerified: true, role: 'instructor' };
ap = await asked();
check('applied? a team account gets its own dashboard, not this', ap.j.applied === false);
acct = { email: 'someone.else@example.ca', role: 'member', emailVerified: true };
ap = await asked();
check('applied? another address: no', ap.j.applied === false);


/* ------------------------------------------------ the booking link, locked */
const CB = { roles: { 'role-a': 'Role A' }, booking: 'https://calendar.example/book', subjects: { 'crs-a': 'lash', 'crs-b': 'lash', 'crs-c': 'nails' } };
check('booking: one course - no link', bookingFor({ 'crs-a': 'now' }, CB) === null);
check('booking: two courses, one subject - no link', bookingFor({ 'crs-a': 'now', 'crs-b': 'prep' }, CB) === null);
check('booking: two subjects, but one only "would learn" - no link', bookingFor({ 'crs-a': 'now', 'crs-c': 'learn' }, CB) === null);
check('booking: two courses in two subjects - the link', bookingFor({ 'crs-a': 'prep', 'crs-c': 'now' }, CB) === 'https://calendar.example/book');
check('booking: no link set - nothing', bookingFor({ 'crs-a': 'now', 'crs-c': 'now' }, { ...CB, booking: '' }) === null);
fresh();
{
  const send = async (courses) => { const res = await handleTeach(new Request('https://site.example' + TEACH_PATH, {
    method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '198.51.100.' + Math.floor(Math.random() * 200) },
    body: JSON.stringify({ ...GOOD, courses }) }), env, ctx, CATALOGUE, CB); return res.json(); };
  let j = await send({ 'crs-a': 'now', 'crs-b': 'now' });
  check('sent: two lash courses - saved, no booking link in the answer', j.ok === true && !('booking' in j), JSON.stringify(j));
  j = await send({ 'crs-a': 'now', 'crs-c': 'prep' });
  check('sent: lash and nails - saved, with the booking link', j.ok === true && j.booking === 'https://calendar.example/book', JSON.stringify(j));
}


/* ------------------------------------------------ sorting: contact or lead */
fresh();
{
  const send = async (courses, marketing, email) => { const res = await handleTeach(new Request('https://site.example' + TEACH_PATH, {
    method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '203.0.113.' + Math.floor(Math.random() * 200) },
    body: JSON.stringify({ ...GOOD, email, courses, marketing }) }), env, ctx, CATALOGUE, CB); await Promise.all(waits); return res.json(); };
  const row = (email) => env.ENROLMENTS.prepare('SELECT qualified, marketing, lead_id FROM instructor_applications WHERE email = ?').bind(email).first();
  const leadsFor = (email) => env.ENROLMENTS.prepare('SELECT * FROM leads WHERE email = ?').bind(email).all().then((r) => r.results);
  await send({ 'crs-a': 'now', 'crs-c': 'now' }, true, 'q1@example.ca');
  let r1 = await row('q1@example.ca');
  check('qualified: marked for Contacts, and no lead even with the box ticked', r1.qualified === 1 && !r1.lead_id && (await leadsFor('q1@example.ca')).length === 0, JSON.stringify(r1));
  await send({ 'crs-a': 'now' }, true, 'n1@example.ca');
  r1 = await row('n1@example.ca');
  const l = await leadsFor('n1@example.ca');
  const consent = await env.ENROLMENTS.prepare("SELECT kind, expires_at FROM consents WHERE email = 'n1@example.ca'").first();
  check('not qualified, box ticked: a new lead with express consent, linked', r1.qualified === 0 && r1.marketing === 1 && l.length === 1 && l[0].source === 'instructor-application' && l[0].stage === 'new' && r1.lead_id === l[0].id && consent && consent.kind === 'express' && consent.expires_at === null, JSON.stringify({ r1, l, consent }));
  await send({ 'crs-a': 'now' }, false, 'n2@example.ca');
  r1 = await row('n2@example.ca');
  check('not qualified, box not ticked: no lead', r1.qualified === 0 && r1.marketing === 0 && !r1.lead_id && (await leadsFor('n2@example.ca')).length === 0);
}

/* ------------------------------------------------- the pop-up role: own salon */
{
  const CS = { roles: { 'role-a': 'Role A', 'role-pop': 'Pop-up' }, salonRoles: ['role-pop'] };
  const go = async (body) => {
    const res = await handleTeach(new Request('https://site.example' + TEACH_PATH, {
      method: 'POST', headers: { 'content-type': 'application/json', 'CF-Connecting-IP': '203.0.113.' + Math.floor(Math.random() * 200) },
      body: JSON.stringify(body) }), env, ctx, CATALOGUE, CS);
    return { status: res.status, body: await res.json() };
  };
  const SALON = { salonCity: 'Barrie', rate: '$30 an hour', maps: 'https://maps.example/x', social: '@salon',
    space: 'A commercial suite', phu: 'Yes', insurance: 'Not yet, but I would get it', stations: 'yes', facilities: 'yes' };
  fresh();
  let s = await go({ ...GOOD, role: 'role-pop', studios: [], ...SALON, email: 'pop@example.ca' });
  await Promise.all(waits);
  let row = (await rows())[0];
  check('pop-up role: accepted without studios', s.status === 200 && row && row.studios === '[]', JSON.stringify(s));
  const kept = row && JSON.parse(row.salon);
  check('...the salon answers are kept', kept && kept.city === 'Barrie' && kept.maps === 'https://maps.example/x' && kept.insurance === 'Not yet, but I would get it', row && row.salon);
  check('...and sent with the admin email', told[0] && told[0].salon && told[0].salon.space === 'A commercial suite');
  for (const [k, v, field] of [['maps', '', 'maps'], ['phu', 'Maybe', 'phu'], ['stations', '', 'stations'], ['salonCity', '', 'salonCity']]) {
    fresh();
    s = await go({ ...GOOD, role: 'role-pop', ...SALON, [k]: v });
    check(`pop-up role: refused without ${k}`, s.status === 400 && s.body.field === field, JSON.stringify(s));
  }
  fresh();
  s = await go({ ...GOOD, ...SALON });
  row = (await rows())[0];
  check('a studio role keeps studios and no salon', s.status === 200 && row.salon === null && row.studios === JSON.stringify(['loc-y', 'loc-x']), JSON.stringify(row));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
