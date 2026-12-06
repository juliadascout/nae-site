/* Booking sessions (booking.js): only enrolled, signed-in students; slots from
   the engine; a whole plan booked at once or not at all; a taken time refused;
   a request when nothing fits. Synthetic people only. */
import { makeDb, SCHEMA } from './d1-shim.mjs';
import { handleBooking, torontoNow } from '../booking.js';

let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 300) + ']' : ''}`)); };

const st = (id, type) => ({ id, name: id, type });
const config = {
  rules: { minNoticeHours: 24, maxDaysAhead: 365, gapDays: { min: 1, max: 30 }, bufferMinutes: 15 },
  defaultHours: { days: [0, 1, 2, 3, 4, 5, 6], open: '09:00', close: '17:00' },
  studios: { 'loc-a': { name: 'Studio A', rooms: {
    'Main Room': { stations: [st('H1', 'Hair Styling'), st('N1', 'Nail Care')] },
    'Treatment Room': { stations: [st('B1', 'Treatment Bed'), st('B2', 'Treatment Bed')] } } } },
  unmapped: ['loc-nf'],
  locationNames: { 'loc-a': 'Alpha', 'loc-nf': 'Niagara Falls' },
  courses: {
    lash: { name: 'Lash', station: 'Treatment Bed', sessions: 2, hoursPerSession: 3 },
    nails: { name: 'Nails', station: 'Nail Care', sessions: 1, hoursPerSession: 4 },
    hair: { name: 'Hair', station: 'Hair Styling', sessions: 1, hoursPerSession: 4 },
  },
  instructors: {
    ann: { name: 'Ann', locationIds: ['loc-a'], courseIds: ['lash', 'nails', 'hair'], hours: [{ days: [0, 1, 2, 3, 4, 5, 6], from: '09:00', to: '17:00' }] },
  },
};

let user = null;
const told = [];
const env = {
  NOTIFY: { async booking(d) { told.push(d); return { admins: 2, student: 'sent' }; } },
  ENROLMENTS: makeDb(SCHEMA),
  ACCOUNTS: { async fetch() { return user ? new Response(JSON.stringify({ user }), { status: 200 }) : new Response('{}', { status: 401 }); } },
};
const enrol = (email, course) => env.ENROLMENTS.prepare(`INSERT INTO enrolments (id, created_at, course_id, course_name, with_kit, location_id, total,
  payer_email, stage, stage_since, provider, stripe_session_id) VALUES (?, ?, ?, ?, 0, 'loc-a', 100, ?, 'paid', ?, 'stripe', ?)`)
  .bind(crypto.randomUUID(), new Date().toISOString(), course, course, email, new Date().toISOString(), 'cs_' + Math.random()).run();
const call = async (path, { method = 'GET', body } = {}) => {
  const url = new URL('https://beautycourse.ca/api/booking/' + path);
  const res = await handleBooking(new Request(url, { method, headers: { 'content-type': 'application/json', cookie: 's=1' },
    body: body ? JSON.stringify(body) : undefined }), env, url, config, { catalogue: { site: 'https://beautycourse.ca', seller: { address: '1 Test St' } } });
  return { status: res.status, j: await res.json() };
};

/* A day well past the notice period, so the test never depends on today. */
const day = (n) => { const d = new Date(Date.now() + n * 86400e3); return d.toISOString().slice(0, 10); };
const D1 = day(10), D2 = day(12);

check('Ontario time is a wall-clock string', /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(torontoNow()));
check('torontoNow is Ontario, not UTC', torontoNow(new Date('2026-07-01T16:00:00Z')) === '2026-07-01T12:00');

let r = await call('options?course=lash');
check('not signed in: refused', r.status === 401);
user = { email: 'Sam@Example.ca', name: 'Sam Test', emailVerified: false };
r = await call('options?course=lash');
check('email not confirmed: refused, and told why', r.status === 403 && /Confirm your email/.test(r.j.error));
user = { ...user, emailVerified: true };
r = await call('options?course=lash');
check('not enrolled in the course: refused', r.status === 403 && /once you have enrolled/.test(r.j.error));

await enrol('sam@example.ca', 'lash');
r = await call('options?course=lash');
check('enrolled: the plan and the studios', r.status === 200 && r.j.course.sessions === 2 && r.j.studios.some((s) => s.id === 'loc-a' && s.bookable)
  && r.j.studios.some((s) => s.id === 'loc-nf' && !s.bookable), JSON.stringify(r.j));
check('studios carry the short names students know', r.j.studios.map((s) => s.name).join() === 'Alpha,Niagara Falls');

r = await call(`slots?course=lash&studio=loc-a&from=${D1}&days=1`);
check('slots come from the engine, with the instructor by name', r.status === 200 && r.j.slots[0]?.start === `${D1}T09:00` && r.j.slots[0]?.instructor === 'Ann', JSON.stringify(r.j).slice(0, 200));

r = await call('book', { method: 'POST', body: { course: 'lash', studio: 'loc-a', starts: [`${D1}T09:00`] } });
check('a plan with the wrong number of sessions is refused', r.status === 400 && r.j.error === 'Choose 2 sessions');
r = await call('book', { method: 'POST', body: { course: 'lash', studio: 'loc-a', starts: [`${D1}T09:00`, `${D2}T13:00`] } });
check('a good plan becomes a request, not a booking (every booking is approved first)', r.status === 200 && r.j.requested === true, JSON.stringify(r.j));
let rows = (await env.ENROLMENTS.prepare("SELECT * FROM class_bookings").all()).results;
check('...stored once, as requested, with both chosen times and the studio', rows.length === 1 && rows[0].status === 'requested'
  && rows[0].location_id === 'loc-a' && rows[0].starts_at === null && rows[0].student_email === 'sam@example.ca'
  && JSON.parse(rows[0].wishes).map((w) => w.date + 'T' + w.time).join() === `${D1}T09:00,${D2}T13:00`, JSON.stringify(rows));
check('...and the student and admins are told it is a request, with the times',
  told.length === 1 && told[0].kind === 'requested' && told[0].email === 'sam@example.ca' && told[0].course === 'Lash'
  && told[0].studio === 'Alpha' && told[0].wishes.length === 2, JSON.stringify(told[0]));
r = await call('book', { method: 'POST', body: { course: 'lash', studio: 'loc-a', starts: [`${D1}T09:00`, `${D2}T13:00`] } });
check('the same course cannot be requested twice', r.status === 409);
/* Approved in the apps (booking-admin.js approveBid): Sam's sessions are booked with Ann. */
for (const [n, st, en] of [[1, `${D1}T09:00`, `${D1}T12:00`], [2, `${D2}T13:00`, `${D2}T16:00`]]) {
  await env.ENROLMENTS.prepare(`INSERT INTO class_bookings (id, created_at, plan_id, course_id, location_id, room, instructor_id, starts_at, ends_at,
    session_no, student_email, student_name, status) VALUES (?, ?, ?, 'lash', 'loc-a', 'Treatment Room', 'ann', ?, ?, ?, 'sam@example.ca', 'Sam', 'booked')`)
    .bind(crypto.randomUUID(), new Date().toISOString(), rows[0].id, st, en, n).run();
}
await env.ENROLMENTS.prepare("UPDATE class_bookings SET status = 'approved' WHERE id = ?").bind(rows[0].id).run();

/* Another student, the same lash session: joins it (two beds). */
user = { email: 'kim@example.ca', name: 'Kim', emailVerified: true };
await enrol('kim@example.ca', 'lash');
r = await call(`slots?course=lash&studio=loc-a&from=${D1}&days=1`);
check('a second lash student sees the same session as joinable', r.j.slots.find((s) => s.start === `${D1}T09:00`)?.join === true);

/* Nails in the Main Room vs a booked hair class. */
user = { email: 'lee@example.ca', name: 'Lee', emailVerified: true };
await enrol('lee@example.ca', 'hair');
r = await call('book', { method: 'POST', body: { course: 'hair', studio: 'loc-a', starts: [`${D1}T09:00`] } });
check('hair cannot take 9:00 on day 1: Ann is teaching lashes then', r.status === 409);
r = await call('book', { method: 'POST', body: { course: 'hair', studio: 'loc-a', starts: [`${D2}T09:00`] } });
check('hair at a free time is requested', r.status === 200 && r.j.requested === true);
await env.ENROLMENTS.prepare(`INSERT INTO class_bookings (id, created_at, plan_id, course_id, location_id, room, instructor_id, starts_at, ends_at, session_no, student_email, status) VALUES (?, ?, 'p-hair', 'hair', 'loc-a', 'Main Room', 'ann', ?, ?, 1, 'lee@example.ca', 'booked')`).bind(crypto.randomUUID(), new Date().toISOString(), `${D2}T09:00`, `${D2}T13:00`).run();
user = { email: 'max@example.ca', name: 'Max', emailVerified: true };
await enrol('max@example.ca', 'nails');
r = await call(`slots?course=nails&studio=loc-a&from=${D2}&days=1`);
check('nails are not offered while hair has the Main Room on day 2', !r.j.slots.some((s) => s.start < `${D2}T13:15`), r.j.slots.map((s) => s.start).join());
r = await call('book', { method: 'POST', body: { course: 'nails', studio: 'loc-a', starts: [`${D2}T09:00`] } });
check('...and booking that time anyway is refused', r.status === 409 && /no longer free/.test(r.j.error));
const toldBefore = told.length;

/* A request when nothing fits. */
r = await call('request', { method: 'POST', body: { course: 'nails', studio: 'loc-a', wishes: [{ date: D1, time: '18:00' }, { date: 'x', time: '1' }], note: 'Evenings only please' } });
check('a request is kept, with its valid wishes and note', r.status === 200);
const req = await env.ENROLMENTS.prepare("SELECT * FROM class_bookings WHERE status = 'requested' AND student_email = 'max@example.ca'").first();
check('...and the admins hear about the request, with the note', told.at(-1).kind === 'requested' && told.at(-1).wishes.length === 1 && told.at(-1).note === 'Evenings only please');
check('...as requested, not booked', req?.student_email === 'max@example.ca' && JSON.parse(req.wishes).length === 1 && req.note === 'Evenings only please' && req.starts_at === null);
r = await call('request', { method: 'POST', body: { course: 'nails', studio: 'loc-a', wishes: [{ date: D1, time: '18:00' }] } });
check('...and only once per course', r.status === 409 && told.length === toldBefore + 1);
r = await call('mine');
check('the student sees their request', r.j.bookings.length === 1 && r.j.bookings[0].status === 'requested' && r.j.bookings[0].course === 'Nails');
user = { email: 'sam@example.ca', name: 'Sam', emailVerified: true };
r = await call('mine');
check('...and Sam sees both sessions, in order (and no longer the request)', r.j.bookings.filter((b) => b.status === 'booked').length === 2 && r.j.bookings.find((b) => b.status === 'booked').start === `${D1}T09:00`, JSON.stringify(r.j.bookings));

/* Dated classes (worker/classes.json, the /classes/ page's list). */
const classes = { classes: [
  { id: 'k-open', courseId: 'nails', studio: 'loc-a', date: D2, start: '15:00', end: '19:00' },
  { id: 'k-past', courseId: 'nails', studio: 'loc-a', date: day(-2), start: '10:00', end: '14:00' },
  { id: 'k-lash', courseId: 'lash', studio: 'loc-a', date: D2, start: '10:00', end: '14:00' },
] };
const callK = async (path, body) => {
  const url = new URL('https://beautycourse.ca/api/booking/' + path);
  const res = await handleBooking(new Request(url, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', cookie: 's=1' },
    body: body ? JSON.stringify(body) : undefined }), env, url, config, { catalogue: {}, classes });
  return { status: res.status, j: await res.json() };
};
user = { email: 'ada@example.ca', name: 'Ada', emailVerified: true };
await enrol('ada@example.ca', 'nails');
r = await callK('classes?course=nails');
check('classes: only the course\'s classes still to come', r.status === 200 && r.j.classes.map((k) => k.id).join() === 'k-open' && r.j.classes[0].studioName === 'Alpha', JSON.stringify(r.j));
r = await callK('class', { course: 'nails', classId: 'k-lash' });
check('class: another course\'s class is refused', r.status === 400);
r = await callK('class', { course: 'nails', classId: 'k-past' });
check('class: a past class is refused', r.status === 400);
r = await callK('class', { course: 'nails', classId: 'k-open' });
const kreq = await env.ENROLMENTS.prepare("SELECT * FROM class_bookings WHERE student_email = 'ada@example.ca'").first();
check('class: picking a class saves a request for its date, time and studio', r.status === 200 && r.j.requested
  && kreq.status === 'requested' && kreq.location_id === 'loc-a' && JSON.parse(kreq.wishes)[0].classId === 'k-open'
  && JSON.parse(kreq.wishes)[0].end === '19:00' && told.at(-1).kind === 'requested', JSON.stringify(kreq));
r = await callK('class', { course: 'nails', classId: 'k-open' });
check('class: only once per course', r.status === 409);

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
