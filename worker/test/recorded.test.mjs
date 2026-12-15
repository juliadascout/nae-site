/* Hand-recorded payments (recorded.js): a student added and marked paid in
   the apps' Students can see the course on their account and book it, from
   any address the team keeps for them, with Gmail's dots ignored.
   Synthetic people only. */
import { makeDb, SCHEMA } from './d1-shim.mjs';
import { inboxKey, recordedCourses, recordedEnrolment } from '../recorded.js';
import { myCourses } from '../mycourses.js';
import { handleBooking } from '../booking.js';
import prices from '../prices.json' with { type: 'json' };

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 300) + ']' : ''}`)); };

check('Gmail: dots do not matter', inboxKey('Ab.Cd@gmail.com') === inboxKey('abcd@gmail.com'));
check('Gmail: a +tag does not matter, googlemail is gmail', inboxKey('a.bcd+nae@googlemail.com') === 'abcd@gmail.com');
check('other domains keep their dots', inboxKey('a.b@example.ca') !== inboxKey('ab@example.ca'));

const db = makeDb(SCHEMA);
check('no Students tables yet: nothing, not an error', (await recordedCourses(db, 'a@b.ca')).length === 0);
await db.prepare(`CREATE TABLE student_courses (id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, course_id TEXT, course_text TEXT, location_id TEXT,
  status TEXT NOT NULL, paid TEXT NOT NULL DEFAULT 'no', kit TEXT, cost TEXT, started_on TEXT, notes TEXT, source TEXT NOT NULL,
  source_key TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`).run();
const lead = (id, email) => db.prepare(`INSERT INTO leads (id, created_at, updated_at, email, source, stage, stage_since)
  VALUES (?, 'x', 'x', ?, 'enquiry', 'new', 'x')`).bind(id, email).run();
const course = (id, leadId, courseId, status, paid = 'yes', kit = null) => db.prepare(`INSERT INTO student_courses
  (id, lead_id, course_id, location_id, status, paid, kit, source, created_at, updated_at)
  VALUES (?, ?, ?, 'loc-stc', ?, ?, ?, 'manual', 'x', 'x')`).bind(id, leadId, courseId, status, paid, kit).run();

const BROW = 'crs-brow-shaping-and-waxing';
await lead('l-mar', 'mar.ina@gmail.com');
await course('c1', 'l-mar', BROW, 'enrolled', 'yes', '100');
await lead('l-old', 'old@example.ca');
await course('c2', 'l-old', BROW, 'completed');
await lead('l-unpaid', 'unpaid@example.ca');
await course('c3', 'l-unpaid', BROW, 'enrolled', 'no');
await lead('l-gone', 'gone@example.ca');
await course('c4', 'l-gone', BROW, 'cancelled', 'yes');

check('before "other emails" exists: the main address is found', (await recordedCourses(db, 'mar.ina@gmail.com')).length === 1);
check('...and its dot-less spelling too', (await recordedCourses(db, 'MARINA@gmail.com')).length === 1);

await db.prepare(`CREATE TABLE student_extras (lead_id TEXT PRIMARY KEY, interest TEXT, not_offered TEXT, other_emails TEXT,
  merged_into TEXT, updated_at TEXT NOT NULL)`).run();
await db.prepare(`INSERT INTO student_extras (lead_id, other_emails, updated_at) VALUES ('l-mar', '["mar.work@example.ca"]', 'x')`).run();
check('another address the team keeps for her finds her course', (await recordedCourses(db, 'Mar.Work@example.ca')).length === 1);
check('paid and enrolled: may book', await recordedEnrolment(db, 'marina@gmail.com', BROW));
check('completed: listed, but not bookable again', (await recordedCourses(db, 'old@example.ca')).length === 1 && !(await recordedEnrolment(db, 'old@example.ca', BROW)));
check('not paid: nothing', (await recordedCourses(db, 'unpaid@example.ca')).length === 0);
check('cancelled: nothing', (await recordedCourses(db, 'gone@example.ca')).length === 0);
check("a stranger sees nobody else's course", (await recordedCourses(db, 'stranger@gmail.com')).length === 0);
await db.prepare(`INSERT INTO student_extras (lead_id, merged_into, updated_at) VALUES ('l-old', 'l-mar', 'x')`).run();
check('a record merged into another is not counted twice', (await recordedCourses(db, 'old@example.ca')).length === 0);

/* My courses, through the account page's own endpoint. */
const PEOPLE = {
  'nae_session=one': { email: 'marina@gmail.com', emailVerified: true },
  'nae_session=two': { email: 'mar.ina@gmail.com', emailVerified: true },
  'nae_session=raw': { email: 'mar.ina@gmail.com', emailVerified: false },
};
const accounts = { async fetch(r) {
  const who = PEOPLE[r.headers.get('Cookie')];
  return who ? new Response(JSON.stringify({ user: who }), { status: 200 }) : new Response('{}', { status: 401 });
} };
const env = { ACCOUNTS: accounts, ENROLMENTS: db };
const mine = async (cookie) => (await myCourses(new Request('https://site.test/api/account/courses', { headers: { Cookie: cookie } }), env, prices)).json();
let r = await mine('nae_session=one');
check('My courses: the hand-recorded course shows on one account', r.courses.length === 1 && r.courses[0].courseId === BROW
  && r.courses[0].status === 'Paid' && r.courses[0].withKit === true && r.courses[0].studio === 'St. Catharines', JSON.stringify(r));
r = await mine('nae_session=two');
check('...and on her other account', r.courses.length === 1 && r.courses[0].status === 'Paid');
check('...with no amounts or addresses', !JSON.stringify(r).includes('@') && r.courses[0].total === null);
r = await mine('nae_session=raw');
check('an unconfirmed address still sees nothing', r.courses.length === 0 && r.confirmEmail === true);

await db.prepare(`INSERT INTO enrolments (id, created_at, course_id, course_name, with_kit, location_id, total, payer_email,
   stage, stage_since, provider, stripe_session_id) VALUES ('e1', '2026-12-01T10:00:00Z', ?, 'Brow Shaping and Waxing', 0, 'loc-stc', 300,
   'mar.ina@gmail.com', 'paid', 'x', 'stripe', 'cs_1')`).bind(BROW).run();
r = await mine('nae_session=two');
check('also bought online: the course is listed once', r.courses.length === 1, JSON.stringify(r));
await db.prepare("DELETE FROM enrolments").run();

/* Booking: the account page's "Book your sessions". */
const config = {
  rules: { minNoticeHours: 24, maxDaysAhead: 365, gapDays: { min: 1, max: 30 }, bufferMinutes: 15 },
  defaultHours: { days: [0, 1, 2, 3, 4, 5, 6], open: '09:00', close: '17:00' },
  studios: { 'loc-stc': { name: 'St. Catharines', rooms: { 'Main Room': { stations: [{ id: 'B1', name: 'B1', type: 'Treatment Bed' }] } } } },
  locationNames: { 'loc-stc': 'St. Catharines' },
  courses: { [BROW]: { name: 'Brow Shaping and Waxing', station: 'Treatment Bed', sessions: 1, hoursPerSession: 3 } },
  instructors: {},
};
const book = async (cookie) => {
  const url = new URL(`https://beautycourse.ca/api/booking/options?course=${BROW}`);
  const res = await handleBooking(new Request(url, { headers: { cookie } }), env, url, config, {});
  return { status: res.status, j: await res.json() };
};
r = await book('nae_session=one');
check('booking: the dot-less account may book her hand-paid course', r.status === 200, JSON.stringify(r.j));
r = await book('nae_session=two');
check('booking: so may the dotted one', r.status === 200);
PEOPLE['nae_session=x'] = { email: 'stranger@gmail.com', emailVerified: true };
r = await book('nae_session=x');
check('booking: someone else is still refused', r.status === 403);

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
