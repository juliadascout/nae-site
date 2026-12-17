/* The weekly numbers for the ROI sheet (roi.js). Synthetic people only. */
import { makeDb, SCHEMA } from './d1-shim.mjs';
import { handleRoi, ontarioMidnight, mondayOf } from '../roi.js';

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 300) + ']' : ''}`)); };

/* The two tables the apps' side made, as they are in the database. */
const EXTRA = `
CREATE TABLE class_bookings (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, plan_id TEXT NOT NULL, course_id TEXT NOT NULL, location_id TEXT NOT NULL,
  room TEXT, instructor_id TEXT, starts_at TEXT, ends_at TEXT, session_no INTEGER, student_email TEXT NOT NULL, student_name TEXT, status TEXT NOT NULL,
  wishes TEXT, note TEXT, calendar_event_id TEXT, decided_by TEXT, decided_at TEXT);
CREATE TABLE student_courses (id TEXT PRIMARY KEY, lead_id TEXT NOT NULL, course_id TEXT, course_text TEXT, location_id TEXT, status TEXT NOT NULL,
  paid TEXT NOT NULL DEFAULT 'no', kit TEXT, cost TEXT, started_on TEXT, notes TEXT, source TEXT NOT NULL, source_key TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);`;
const db = makeDb(SCHEMA + EXTRA);
const env = { ENROLMENTS: db, ROI_TOKEN: 'tok_secret_123' };
let n = 0;
const lead = (at, source, channel, test = false) => {
  const id = `L${++n}`;
  db.prepare(`INSERT INTO leads (id, created_at, updated_at, email, source, stage, stage_since, channel) VALUES (?, ?, ?, ?, ?, 'new', ?, ?)`)
    .bind(id, at, at, `p${n}@example.ca`, source, at, channel).run();
  if (test) db.prepare(`INSERT INTO lead_events (id, lead_id, at, kind) VALUES (?, ?, ?, 'test purchase')`).bind('E' + n, id, at).run();
};
const sale = (at, total, tax, stage, channel, provider = 'stripe') =>
  db.prepare(`INSERT INTO enrolments (id, created_at, course_id, course_name, total, tax, stage, stage_since, provider, channel) VALUES (?, ?, 'crs-a', 'A', ?, ?, ?, ?, ?, ?)`)
    .bind(`S${++n}`, at, total, tax, stage, at, provider, channel).run();
const booking = (start, email, note = null, status = 'booked') =>
  db.prepare(`INSERT INTO class_bookings (id, created_at, plan_id, course_id, location_id, instructor_id, starts_at, student_email, status, note) VALUES (?, ?, 'p', 'crs-x', 'loc-stc', 'ins-t', ?, ?, ?, ?)`)
    .bind(`B${++n}`, start, start, email, status, note).run();

/* Week of Mon 7 Dec 2026 (Ontario). 7 Dec 00:30 Ontario is 05:30 UTC. */
await lead('2026-12-07T05:30:00.000Z', 'enquiry', 'meta_ads');
await lead('2026-12-09T15:00:00.000Z', 'checkout', null);
await lead('2026-12-10T15:00:00.000Z', 'scholarship', 'social');
await lead('2026-12-07T04:30:00.000Z', 'enquiry', 'search');       // Sun 6 Dec, 11:30 pm in Ontario: the week before
await lead('2026-12-08T15:00:00.000Z', 'import', null);              // an old list brought in: not a new lead
await lead('2026-12-08T15:00:00.000Z', 'checkout', null, true);      // a staff test purchase
await sale('2026-12-08T15:00:00.000Z', 339, 39, 'paid', 'meta_ads');
await sale('2026-12-09T15:00:00.000Z', 113, 13, 'paid', null);
await sale('2026-12-09T16:00:00.000Z', 226, 26, 'refunded', 'search');
await sale('2026-12-09T17:00:00.000Z', 999, 99, 'paid', null, 'simulated');
/* A staff test purchase as simulate.js writes it: a made-up "cs_test_SIM..." session
   and provider 'simulated'. Whatever its total, it is not a sale. */
await db.prepare(`INSERT INTO enrolments (id, created_at, course_id, course_name, total, tax, stage, stage_since, provider, channel, stripe_session_id)
  VALUES ('SIM1', '2026-12-09T18:00:00.000Z', 'crs-a', 'A', 4321, 497, 'paid', '2026-12-09T18:00:00.000Z', 'simulated', 'meta_ads', 'cs_test_SIM123456789')`).run();
await db.prepare(`INSERT INTO student_courses (id, lead_id, status, paid, cost, source, created_at, updated_at) VALUES ('C1', 'L1', 'active', 'yes', '$1,200.00', 'manual', '2026-12-08T15:00:00Z', '2026-12-08T15:00:00Z')`).run();
await booking('2026-12-08T10:00', 'a@example.ca');
await booking('2026-12-08T10:00', 'B@example.ca');
await booking('2026-12-08T10:00', 'b@example.ca');                  // the same student twice
await booking('2026-12-10T13:00', 'c@example.ca');
await booking('2026-12-10T13:00', 'd@example.ca', null, 'cancelled');
await booking('2026-12-11T13:00', 'e@example.ca', 'TEST Prescheduled workshop (x)');

check('Ontario midnight, winter', ontarioMidnight('2026-12-07') === '2026-12-07T05:00:00.000Z');
check('Ontario midnight, summer', ontarioMidnight('2026-07-06') === '2026-07-06T04:00:00.000Z');
check('the week of an instant, in Ontario', mondayOf(Date.parse('2026-12-07T04:30:00Z')) === '2026-11-30' && mondayOf(Date.parse('2026-12-13T23:00:00Z')) === '2026-12-07');

const call = (q, auth = 'Bearer tok_secret_123', e = env) =>
  handleRoi(new Request('https://beautycourse.ca/api/roi/weekly' + q, { headers: auth ? { authorization: auth } : {} }), e, new URL('https://beautycourse.ca/api/roi/weekly' + q),
    { catalogue: { courses: { 'crs-x': { name: 'Course X' } }, studios: { 'loc-stc': { name: 'St. Catharines' } } }, bookingConfig: { instructors: { 'ins-t': { name: 'Tanisha' } } } });

check('no secret set: as if it did not exist', (await call('', 'Bearer x', { ENROLMENTS: db })).status === 404);
check('wrong or missing secret: refused', (await call('?from=2026-12-07&to=2026-12-14', 'Bearer nope')).status === 401 && (await call('?from=2026-12-07&to=2026-12-14', null)).status === 401);
check('only Mondays', (await call('?from=2026-12-08&to=2026-12-14')).status === 400 && (await call('?from=2026-12-14&to=2026-12-07')).status === 400);
check('at most 60 weeks', (await call('?from=2025-01-06&to=2026-12-14')).status === 400);

const res = await call('?from=2026-11-30&to=2026-12-14');
const body = await res.json();
const [prev, w] = body.weeks;
check('one row per week', res.status === 200 && body.weeks.length === 2 && w.week === '2026-12-07' && prev.week === '2026-11-30', JSON.stringify(body.weeks.map((x) => x.week)));
check('new leads, by channel; not imports or tests', w.leads.total === 3 && w.leads.by.meta_ads === 1 && w.leads.by.social === 1 && w.leads.by.unknown === 1, JSON.stringify(w.leads));
check('a Sunday-night lead is in the week before', prev.leads.total === 1 && prev.leads.by.search === 1);
check('paid enrolments, not test purchases', w.enrolments.total === 2 && w.enrolments.by.meta_ads === 1 && w.enrolments.by.unknown === 1, JSON.stringify(w.enrolments));
check('revenue is without HST', w.enrolments.revenue === 400 && w.enrolments.revenueBy.meta_ads === 300);
check('a simulated test purchase (cs_test_SIM..., provider simulated) is in no total or revenue',
  (await db.prepare(`SELECT COUNT(*) AS n FROM enrolments WHERE stripe_session_id LIKE 'cs_test_SIM%' AND provider = 'simulated'`).first()).n === 1
  && w.enrolments.total === 2 && w.enrolments.revenue === 400 && w.enrolments.revenueBy.meta_ads === 300 && w.enrolments.by.meta_ads === 1
  && w.enrolments.refunded === 1, JSON.stringify(w.enrolments));
check('a refund is counted as a refund', w.enrolments.refunded === 1 && w.enrolments.refundedAmount === 200);
check('payments marked paid in the apps', w.otherPayments.count === 1 && w.otherPayments.amount === 1200);
check('classes: one per course, place and time; students counted once', w.classes.run === 2 && w.classes.students === 3, JSON.stringify(w.classes));
const cl = body.classes.find((c) => c.time === '10:00');
check('...listed with names, not ids', cl?.course === 'Course X' && cl?.location === 'St. Catharines' && cl?.instructor === 'Tanisha' && cl?.students === 2, JSON.stringify(cl));
check('no names or addresses of people anywhere', !/@|p\d@/.test(JSON.stringify(body)));
check('nothing missing', body.missing.length === 0);

const bare = await (await call('?from=2026-12-07&to=2026-12-14', 'Bearer tok_secret_123', { ENROLMENTS: makeDb(SCHEMA), ROI_TOKEN: 'tok_secret_123' })).json();
check('a table that is not there is said to be missing, not counted as 0', bare.missing.includes('classes') && bare.missing.includes('otherPayments'), JSON.stringify(bare.missing));

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
