import { findSlots, checkPlan, roomsFor, toMin, fromMin } from "./booking-engine.js";
import { recordedEnrolment } from "./recorded.js";

/* Booking course sessions, for a student who has paid for the course.

     GET  /api/booking/options?course=   the course's session plan and studios
     GET  /api/booking/slots?course=&studio=&from=YYYY-MM-DD&days=14
     POST /api/booking/book     { course, studio, starts: ["YYYY-MM-DDTHH:MM", ...] }
     POST /api/booking/request  { course, studio, wishes: [{ date, time }], note }
     GET  /api/booking/classes?course=   the course's upcoming dated classes
     POST /api/booking/class    { course, classId }
     GET  /api/booking/mine     the signed-in student's sessions and requests

   Every booking is a request (Julia, 6 Dec 2026). Picking open times, picking
   a dated class (worker/classes.json, the list /classes/ shows) or asking for
   other times all save a request. Instructors bid on it in the apps and an
   administrator or staff account (sales@) approves one bid; only then is
   anything booked (booking-admin.js bid, approveBid). Checkout is unchanged:
   all of this happens after payment. A paid dated workshop (recordWorkshop)
   is the one exception, booked at payment as before.

   The rules live in booking-engine.js and the config the build copies here
   from nae-data (booking-config.json). Bookings are kept in the
   nae-enrolments database beside the enrolments they belong to; the table is
   made on first use, so a deploy never waits on a manual migration.

   Who may book: a signed-in student with a paid enrolment for that course
   (the same record "My courses" reads). A request needs the same, and is
   decided by a person in the apps - nothing is promised until then.

   Times are Ontario wall-clock (see booking-engine.js). Google Calendar
   sync (the instructor's invite, the room, busy times) is added on top of
   this and does not change what is stored here. */

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const fail = (status, error) => json({ error }, status);

export const BOOKING_PREFIX = "/api/booking/";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS class_bookings (
     id            TEXT PRIMARY KEY,
     created_at    TEXT NOT NULL,
     plan_id       TEXT NOT NULL,          -- every session booked together
     course_id     TEXT NOT NULL,
     location_id   TEXT NOT NULL,
     room          TEXT,                   -- Floor Section; null for a request
     instructor_id TEXT,
     starts_at     TEXT,                   -- Ontario wall clock, YYYY-MM-DDTHH:MM
     ends_at       TEXT,
     session_no    INTEGER,
     student_email TEXT NOT NULL,
     student_name  TEXT,
     status        TEXT NOT NULL,          -- booked | requested | declined | cancelled
     wishes        TEXT,                   -- a request's dates and times (JSON)
     note          TEXT,
     calendar_event_id TEXT,
     decided_by    TEXT,
     decided_at    TEXT
   )`,
  "CREATE INDEX IF NOT EXISTS class_bookings_room ON class_bookings(location_id, room, starts_at)",
  "CREATE INDEX IF NOT EXISTS class_bookings_student ON class_bookings(student_email, course_id)",
  "CREATE INDEX IF NOT EXISTS class_bookings_instructor ON class_bookings(instructor_id, starts_at)",
  "CREATE INDEX IF NOT EXISTS class_bookings_status ON class_bookings(status, created_at)",
  /* Instructors offering to teach a request: one bid per instructor per
     request. status: open | chosen | passed (another bid was chosen, or the
     request was declined or booked another way) | withdrawn. */
  `CREATE TABLE IF NOT EXISTS class_bids (
     id            TEXT PRIMARY KEY,
     request_id    TEXT NOT NULL,
     instructor_id TEXT NOT NULL,
     note          TEXT,
     status        TEXT NOT NULL,
     created_at    TEXT NOT NULL,
     decided_by    TEXT,
     decided_at    TEXT,
     UNIQUE (request_id, instructor_id)
   )`,
  "CREATE INDEX IF NOT EXISTS class_bids_request ON class_bids(request_id, status)",
];
let ready = null;
export async function ensureTable(db) {
  if (!ready) ready = db.batch(SCHEMA.map((q) => db.prepare(q))).catch((e) => { ready = null; throw e; });
  return ready;
}

/* A dated workshop someone paid for (a prescheduled workshop, blackfriday.js): one
   session at a fixed time, booked as soon as the payment is in. Students in
   the same workshop share a row's start, end and room, so the engine counts
   them as one session and keeps the room for it. Written once per student
   and workshop, however often Stripe repeats the event. The instructor is
   assigned later, in the apps. */
export async function recordWorkshop(db, config, { courseId, locationId, start, end, email, name, note }) {
  if (!db || !email || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(start || "") || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(end || "")) return "skipped";
  await ensureTable(db);
  const who = String(email).toLowerCase();
  const there = await db.prepare(
    "SELECT 1 FROM class_bookings WHERE student_email = ? AND course_id = ? AND starts_at = ? AND status = 'booked' LIMIT 1",
  ).bind(who, courseId, start).first();
  if (there) return "repeat";
  const room = ((config && config.courses && roomsFor(config, courseId, locationId)[0]) || {}).room || null;
  const id = crypto.randomUUID();
  await db.prepare(
    `INSERT INTO class_bookings (id, created_at, plan_id, course_id, location_id, room, instructor_id, starts_at, ends_at,
       session_no, student_email, student_name, status, note) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, 1, ?, ?, 'booked', ?)`,
  ).bind(id, new Date().toISOString(), id, courseId, locationId || "any", room, start, end, who, name || null, note || null).run();
  return "new";
}

/* Now, on the Ontario wall clock. */
export function torontoNow(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/* The dated classes a student can still pick for a course: ready (studio and
   times) and not started yet. Same list as the /classes/ page. */
export function openClasses(classes, courseId, now) {
  return ((classes && classes.classes) || []).filter((k) => k.courseId === courseId && k.studio && k.start && k.end
    && `${k.date}T${k.start}` > now);
}

async function whoIs(request, env) {
  if (!env.ACCOUNTS) return { error: fail(503, "Accounts are not available just now") };
  try {
    const r = await env.ACCOUNTS.fetch(new Request("https://accounts.internal/api/auth/me", {
      headers: { Cookie: request.headers.get("Cookie") || "" },
    }));
    if (!r.ok) return { error: fail(401, "Sign in to book your sessions.") };
    const u = (await r.json()).user;
    if (!u || !u.email) return { error: fail(401, "Sign in to book your sessions.") };
    if (!u.emailVerified) return { error: fail(403, "Confirm your email address first: check your inbox for our link.") };
    return { user: u };
  } catch (e) {
    return { error: fail(503, "Accounts are not available just now") };
  }
}

/* Paid online with this address, or paid in person and recorded by the team
   in the apps under any of the student's addresses (recorded.js). */
async function enrolled(db, email, courseId) {
  const r = await db.prepare(
    `SELECT 1 FROM enrolments WHERE lower(payer_email) = ? AND course_id = ?
       AND provider <> 'paypal' AND stage = 'paid' LIMIT 1`,
  ).bind(email, courseId).first();
  return !!r || recordedEnrolment(db, email, courseId);
}

/* Every live booking, one per session: students in the same session are
   counted together, which is what the engine's "join" rule needs. */
export async function liveBookings(db) {
  const { results } = await db.prepare(
    `SELECT MIN(id) AS id, course_id, location_id, room, instructor_id, starts_at, ends_at, COUNT(*) AS students
       FROM class_bookings WHERE status = 'booked' AND starts_at IS NOT NULL
      GROUP BY course_id, location_id, room, instructor_id, starts_at, ends_at`,
  ).all();
  return (results || []).map((b) => ({
    id: b.id, courseId: b.course_id, locationId: b.location_id, room: b.room,
    instructorId: b.instructor_id, start: b.starts_at, end: b.ends_at, students: b.students,
  }));
}

/* Instructors' weekly teaching hours, from the config (the setup sheet).
   Their calendars' busy times join this once Google Calendar is connected. */
export const studioName = (config, id) => (config.locationNames || {})[id] || ((config.studios || {})[id] || {}).name || "";

export const hoursOf = (config) => Object.fromEntries(Object.entries(config.instructors || {})
  .filter(([, i]) => Array.isArray(i.hours) && i.hours.length).map(([id, i]) => [id, i.hours]));

/* The student's confirmation and every administrator's alert, sent by the
   apps (nae-inc worker/notify.js, Notify.booking). What is stored is the
   record; an email that does not go never undoes a booking. */
export async function tell(env, opts, details) {
  const send = (async () => {
    if (!env.NOTIFY || typeof env.NOTIFY.booking !== "function") {
      console.error(`booking ${details.kind}, but nobody was emailed: no NOTIFY.booking`);
      return;
    }
    try {
      const r = await env.NOTIFY.booking(details);
      if (!r || !r.admins) console.error(`booking ${details.kind}, but no administrator was emailed:`, JSON.stringify(r));
    } catch (e) {
      console.error(`booking ${details.kind}, but nobody was emailed:`, e.message);
    }
  })();
  if (opts.ctx && typeof opts.ctx.waitUntil === "function") opts.ctx.waitUntil(send);
  else await send;
}

export async function handleBooking(request, env, url, config, opts = {}) {
  const db = env.ENROLMENTS;
  if (!db) return fail(503, "Booking is not available just now");
  if (!config || !config.courses) return fail(503, "Booking is not set up yet");
  const who = await whoIs(request, env);
  if (who.error) return who.error;
  const email = String(who.user.email).toLowerCase();
  try { await ensureTable(db); } catch (e) {
    console.error("booking: table not ready -", e.message);
    return fail(503, "Booking is not available just now");
  }
  const path = url.pathname.slice(BOOKING_PREFIX.length);

  if (path === "mine" && request.method === "GET") {
    const { results } = await db.prepare(
      `SELECT id, plan_id, course_id, location_id, room, starts_at AS start, ends_at AS end, session_no, status, wishes
         FROM class_bookings WHERE student_email = ? AND status IN ('booked','requested')
        ORDER BY coalesce(starts_at, created_at)`,
    ).bind(email).all();
    return json({ bookings: (results || []).map((b) => ({
      ...b, course: (config.courses[b.course_id] || {}).name || b.course_id,
      studio: (config.locationNames || {})[b.location_id] || ((config.studios || {})[b.location_id] || {}).name || b.location_id,
      wishes: b.wishes ? JSON.parse(b.wishes) : null,
    })) });
  }

  /* Everything else is about one course the student has paid for. */
  let body = {};
  if (request.method === "POST") {
    try { body = await request.json(); } catch (e) { return fail(400, "Expected JSON"); }
    if (!body || typeof body !== "object") return fail(400, "Expected JSON");
  }
  const courseId = (request.method === "GET" ? url.searchParams.get("course") : body.course) || "";
  const course = config.courses[courseId];
  if (!course) return fail(400, "Unknown course");
  if (!(await enrolled(db, email, courseId))) return fail(403, "Book sessions for a course once you have enrolled in it.");
  const already = await db.prepare(
    "SELECT COUNT(*) AS n FROM class_bookings WHERE student_email = ? AND course_id = ? AND status IN ('booked','requested')",
  ).bind(email, courseId).first();

  if (path === "options" && request.method === "GET") {
    const names = config.locationNames || {};
    const studios = Object.entries(config.studios || {}).map(([id, s]) => ({ id, name: names[id] || s.name, bookable: true }));
    for (const id of config.unmapped || []) studios.push({ id, name: names[id] || id, bookable: false });
    return json({
      course: { id: courseId, name: course.name, sessions: course.sessions, hoursPerSession: course.hoursPerSession },
      studios, alreadyBooked: already?.n || 0,
      rules: { minNoticeHours: config.rules.minNoticeHours, maxDaysAhead: config.rules.maxDaysAhead, gapDays: config.rules.gapDays },
    });
  }

  const studio = (request.method === "GET" ? url.searchParams.get("studio") : body.studio) || "";
  const now = torontoNow();

  if (path === "slots" && request.method === "GET") {
    const from = /^\d{4}-\d{2}-\d{2}$/.test(url.searchParams.get("from") || "") ? url.searchParams.get("from") : now.slice(0, 10);
    const days = Math.min(Math.max(Number(url.searchParams.get("days")) || 14, 1), 31);
    const slots = findSlots({ config, courseId, locationId: studio, from, days, now,
      bookings: await liveBookings(db), busy: {}, hours: hoursOf(config) });
    return json({ slots: slots.map((s) => ({
      start: s.start, end: s.end, room: s.room, join: s.join,
      instructor: ((config.instructors || {})[s.instructorId] || {}).name || "",
    })) });
  }

  /* Open times the engine offers, saved as a request with those times: an
     instructor bids, an approver confirms (booking-admin.js approveBid). The
     times must still be free now, so a request never asks for the impossible. */
  if (path === "book" && request.method === "POST") {
    if (already?.n) return fail(409, "You have already booked or requested sessions for this course. Contact us to change them.");
    const starts = Array.isArray(body.starts) ? body.starts.filter((s) => typeof s === "string").sort() : [];
    const problem = checkPlan(config, courseId, starts);
    if (problem) return fail(400, problem);
    const live = await liveBookings(db);
    const picked = [];
    for (let i = 0; i < starts.length; i++) {
      const day = starts[i].slice(0, 10);
      const offer = findSlots({ config, courseId, locationId: studio, from: day, days: 1, now,
        bookings: live, busy: {}, hours: hoursOf(config) }).find((s) => s.start === starts[i]);
      if (!offer) return fail(409, `${starts[i].replace("T", " at ")} is no longer free. Choose another time, or request it.`);
      live.push({ id: `pending-${i}`, courseId, locationId: studio, room: offer.room, instructorId: offer.instructorId,
                  start: offer.start, end: offer.end, students: 1 });
      picked.push({ date: offer.start.slice(0, 10), time: offer.start.slice(11), end: offer.end.slice(11) });
    }
    const id = crypto.randomUUID();
    const at = new Date().toISOString();
    await db.prepare(
      `INSERT INTO class_bookings (id, created_at, plan_id, course_id, location_id, student_email, student_name,
         status, wishes) VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', ?)`,
    ).bind(id, at, id, courseId, studio, email, who.user.name || null, JSON.stringify(picked)).run();
    await tell(env, opts, { kind: "requested", name: who.user.name || "", email, course: course.name, studio: studioName(config, studio),
      wishes: picked, note: "", sentAt: at, site: (opts.catalogue && opts.catalogue.site) || "", seller: (opts.catalogue && opts.catalogue.seller) || null });
    return json({ ok: true, requested: true, requestId: id });
  }

  if (path === "classes" && request.method === "GET") {
    return json({ classes: openClasses(opts.classes, courseId, now).map((k) => ({
      id: k.id, date: k.date, endDate: k.endDate || null, start: k.start, end: k.end,
      studio: k.studio, studioName: studioName(config, k.studio) || k.studio })) });
  }

  /* A dated class: one request for that class's date, time and studio. */
  if (path === "class" && request.method === "POST") {
    if (already?.n) return fail(409, "You have already booked or requested sessions for this course. Contact us to change them.");
    const k = openClasses(opts.classes, courseId, now).find((x) => x.id === body.classId);
    if (!k) return fail(400, "That class is no longer open. Choose another date.");
    const wish = [{ date: k.date, time: k.start, end: k.end, classId: k.id, ...(k.endDate ? { endDate: k.endDate } : {}) }];
    const id = crypto.randomUUID();
    const at = new Date().toISOString();
    await db.prepare(
      `INSERT INTO class_bookings (id, created_at, plan_id, course_id, location_id, student_email, student_name,
         status, wishes) VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', ?)`,
    ).bind(id, at, id, courseId, k.studio, email, who.user.name || null, JSON.stringify(wish)).run();
    await tell(env, opts, { kind: "requested", name: who.user.name || "", email, course: course.name, studio: studioName(config, k.studio),
      wishes: wish, note: "", sentAt: at, site: (opts.catalogue && opts.catalogue.site) || "", seller: (opts.catalogue && opts.catalogue.seller) || null });
    return json({ ok: true, requested: true, requestId: id });
  }

  if (path === "request" && request.method === "POST") {
    if (already?.n) return fail(409, "You have already booked or requested sessions for this course. Contact us to change them.");
    const wishes = (Array.isArray(body.wishes) ? body.wishes : []).slice(0, 12)
      .filter((w) => w && /^\d{4}-\d{2}-\d{2}$/.test(w.date || "") && /^\d{2}:\d{2}$/.test(w.time || ""))
      .map((w) => ({ date: w.date, time: w.time }));
    if (!wishes.length) return fail(400, "Add at least one date and time you would like.");
    if (wishes.some((w) => toMin(`${w.date}T${w.time}`) < toMin(now))) return fail(400, "Those dates have to be in the future.");
    const note = typeof body.note === "string" ? body.note.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim().slice(0, 1000) : "";
    const id = crypto.randomUUID();
    const at = new Date().toISOString();
    await db.prepare(
      `INSERT INTO class_bookings (id, created_at, plan_id, course_id, location_id, student_email, student_name,
         status, wishes, note) VALUES (?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?)`,
    ).bind(id, at, id, courseId, studio || "any", email, who.user.name || null,
           JSON.stringify(wishes), note || null).run();
    await tell(env, opts, { kind: "requested", name: who.user.name || "", email, course: course.name, studio: studioName(config, studio),
      wishes, note, sentAt: at, site: (opts.catalogue && opts.catalogue.site) || "", seller: (opts.catalogue && opts.catalogue.seller) || null });
    return json({ ok: true, requestId: id });
  }

  return fail(404, "No such endpoint");
}

export { fromMin };
