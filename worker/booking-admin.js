import { findSlots, checkPlan, roomsFor, teachersFor, toMin, fromMin } from "./booking-engine.js";
import { ensureTable, liveBookings, hoursOf, studioName, tell, torontoNow } from "./booking.js";

/* What staff do with bookings: the apps' Students screens (nae-inc
   worker/students.js) call these through the Booking entrypoint
   (worker/main.js). No browser can reach them: a named entrypoint has no
   address, and only a Worker on this account with a binding to it can call.

   The apps decide who is asking. They pass:
     scope        null for an administrator or staff (everything), or
                  { courseIds, locationIds } for an instructor: their
                  teachables (tracker record, via users.person_id). Anything
                  outside it is refused here too, not only hidden there.
     canOverride  true only for administrators: book a time the engine would
                  not offer (a clash, short notice), with a warning.
     actor        the account email, kept on the record (decided_by).

   Every change emails the student (Notify.booking: confirmed, changed,
   cancelled, declined), unless the apps pass notify: false on a move, a
   change of instructor or a cancellation (Julia, 7 Dec 2026: small
   corrections should not send the student an email each time). The apps
   only let administrators and staff do that; an instructor's change always
   tells the student. The stored record is what counts: an email that does
   not go never undoes a change, exactly as when a student books.

   Bids (Julia, 6 Dec 2026): every booking is a request. An instructor bids
   to teach it (bid, withdrawBid); an administrator or staff account picks one
   (approveBid), which books it with that instructor. The other bidders' bids
   are marked passed. Instructors may no longer approve (take) a request
   themselves. Instructors' emails live in the apps, so the apps tell the
   bidders; these functions answer with who was chosen and who was passed.

   Every function takes (c, args) with c = { env, config, catalogue, ctx } and
   answers a plain object: { ok: true, ... } or { error, status }. */

const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const no = (status, error) => ({ error, status });
const text = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");

function db(c) {
  if (!c.env || !c.env.ENROLMENTS) throw Object.assign(new Error("Booking is not available just now"), { status: 503 });
  return c.env.ENROLMENTS;
}

const inScope = (scope, row) => !scope || (
  (scope.courseIds || []).includes(row.course_id)
  && (row.location_id === "any" || (scope.locationIds || []).includes(row.location_id)));

/* Who teaches what, where, as the apps have it now. The booking config's
   instructor list is a snapshot (nae-data tools/booking/make_config.py), so
   the apps send the live list from Hours & invoices > Team with each call.
   There an empty list means "every course" or "every studio". The snapshot's
   own fields (calendar, hours) are kept; anyone not in the live list (archived)
   is dropped. Without a live list the snapshot is used as it is. */
export function withInstructors(config, live) {
  if (!Array.isArray(live)) return config;
  const allCourses = Object.keys(config.courses || {}), allStudios = Object.keys(config.studios || {});
  const ids = (v, all) => (Array.isArray(v) && v.length ? v.filter((x) => typeof x === "string" && all.includes(x)) : all);
  const instructors = {};
  for (const t of live) {
    if (!t || typeof t.id !== "string" || !t.id) continue;
    const had = (config.instructors || {})[t.id] || {};
    instructors[t.id] = { calendar: null, hours: null, ...had, name: String(t.name || had.name || ""),
      courseIds: ids(t.courseIds, allCourses), locationIds: ids(t.locationIds, allStudios) };
  }
  return { ...config, instructors };
}

const instructorName = (config, id) => (id && ((config.instructors || {})[id] || {}).name) || "";

function view(config, b) {
  return {
    id: b.id, planId: b.plan_id, createdAt: b.created_at,
    courseId: b.course_id, course: ((config.courses || {})[b.course_id] || {}).name || b.course_id,
    locationId: b.location_id, studio: studioName(config, b.location_id) || (b.location_id === "any" ? "Any studio" : b.location_id),
    room: b.room || null, instructorId: b.instructor_id || null, instructor: instructorName(config, b.instructor_id),
    start: b.starts_at || null, end: b.ends_at || null, sessionNo: b.session_no || null,
    email: b.student_email, name: b.student_name || "", status: b.status,
    wishes: b.wishes ? JSON.parse(b.wishes) : null, note: b.note || "",
    decidedBy: b.decided_by || null, decidedAt: b.decided_at || null,
  };
}

/* The bids on these requests, by request id. An instructor (scope) sees only
   their own bid; staff see every bid, with the instructor's name. */
async function bidsFor(c, ids, scope) {
  const out = {};
  if (!ids.length) return out;
  const { results } = await db(c).prepare(
    `SELECT * FROM class_bids WHERE request_id IN (${ids.map(() => "?").join(",")}) ORDER BY created_at`,
  ).bind(...ids).all();
  for (const b of results || []) {
    if (scope && b.instructor_id !== scope.instructorId) continue;
    (out[b.request_id] = out[b.request_id] || []).push({ id: b.id, instructorId: b.instructor_id,
      instructor: instructorName(c.config, b.instructor_id), note: b.note || "", status: b.status, createdAt: b.created_at });
  }
  return out;
}

/* Close every open bid on a request (it was booked or declined), except the
   chosen one. Answers the instructor ids passed over. */
async function passBids(c, requestId, { chosen = null, by, at }) {
  const d = db(c);
  const { results } = await d.prepare("SELECT id, instructor_id FROM class_bids WHERE request_id = ? AND status = 'open'").bind(requestId).all();
  const passed = (results || []).filter((b) => b.id !== chosen);
  if (passed.length) await d.batch(passed.map((b) => d.prepare(
    "UPDATE class_bids SET status = 'passed', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'open'").bind(by, at, b.id)));
  return passed.map((b) => b.instructor_id);
}

/* The config with one instructor only, so the engine answers "is THIS
   instructor free and qualified then", not "is anybody". */
const onlyTeacher = (config, id) => ({ ...config, instructors: { [id]: (config.instructors || {})[id] } });

/* Would the engine offer exactly this start for this course and studio,
   leaving the given bookings out of the count (the ones being moved)? */
async function offered(c, { courseId, locationId, start, instructorId, leaveOut = [] }) {
  const live = (await liveBookings(db(c))).filter((b) => !leaveOut.includes(b.id));
  const config = instructorId ? onlyTeacher(c.config, instructorId) : c.config;
  return findSlots({ config, courseId, locationId, from: start.slice(0, 10), days: 1, now: torontoNow(),
    bookings: live, busy: {}, hours: hoursOf(c.config) }).find((s) => s.start === start) || null;
}

const endOf = (config, courseId, start) =>
  fromMin(toMin(start) + Math.round(((config.courses[courseId] || {}).hoursPerSession || 0) * 60));

async function rowById(c, id) {
  if (typeof id !== "string" || !/^[0-9a-f-]{8,40}$/i.test(id)) return null;
  return db(c).prepare("SELECT * FROM class_bookings WHERE id = ?").bind(id).first();
}

/* Everybody in the same session as this booking (a workshop or a joined
   class): same course, studio, room and times, still booked. */
async function sessionOf(c, row) {
  const { results } = await db(c).prepare(
    `SELECT * FROM class_bookings WHERE status = 'booked' AND course_id = ? AND location_id = ?
        AND coalesce(room,'') = coalesce(?,'') AND starts_at = ? AND ends_at = ?`,
  ).bind(row.course_id, row.location_id, row.room, row.starts_at, row.ends_at).all();
  return results && results.length ? results : [row];
}

async function email(c, kind, rows, extra = {}) {
  const r = rows[0];
  const config = c.config;
  await tell(c.env, { ctx: c.ctx }, {
    kind, name: r.student_name || "", email: r.student_email,
    course: (config.courses[r.course_id] || {}).name || r.course_id, studio: studioName(config, r.location_id),
    sessions: rows.filter((x) => x.starts_at && x.ends_at).map((x) => ({ start: x.starts_at, end: x.ends_at, room: x.room || "",
      instructor: instructorName(config, x.instructor_id) })),
    sentAt: new Date().toISOString(), site: (c.catalogue && c.catalogue.site) || "",
    seller: (c.catalogue && c.catalogue.seller) || null, ...extra,
  });
}

/* ------------------------------------------------------------ reading */

/* Names for ids, and who teaches what where: for the apps' lists, pickers,
   and an instructor's scope (their record here matches the hours tracker's,
   both made from the setup sheet). No personal data. */
export async function catalogue(c) {
  const config = c.config;
  const names = config.locationNames || {};
  return {
    ok: true,
    courses: Object.fromEntries(Object.entries(config.courses || {}).map(([id, x]) => [id, { name: x.name, group: x.group || "", sessions: x.sessions, hoursPerSession: x.hoursPerSession }])),
    studios: Object.fromEntries([...Object.keys(config.studios || {}), ...(config.unmapped || [])]
      .map((id) => [id, { name: names[id] || ((config.studios || {})[id] || {}).name || id, bookable: !!(config.studios || {})[id] }])),
    instructors: Object.fromEntries(Object.entries(config.instructors || {}).map(([id, i]) => [id, {
      name: i.name, courseIds: i.courseIds || [], locationIds: i.locationIds || [] }])),
  };
}

/* One student's bookings and requests, every status, oldest first. */
export async function forStudent(c, { email, scope = null } = {}) {
  const who = String(email || "").trim().toLowerCase();
  if (!who.includes("@")) return no(400, "Which student?");
  await ensureTable(db(c));
  const { results } = await db(c).prepare(
    "SELECT * FROM class_bookings WHERE student_email = ? ORDER BY coalesce(starts_at, created_at)",
  ).bind(who).all();
  return { ok: true, bookings: (results || []).filter((b) => inScope(scope, b)).map((b) => view(c.config, b)) };
}

/* What is waiting and what is coming: every open request, and the booked
   sessions between from and to (Ontario dates, to inclusive). */
export async function queue(c, { scope = null, from, to } = {}) {
  await ensureTable(db(c));
  const today = torontoNow().slice(0, 10);
  const a = DAY.test(from || "") ? from : today;
  const z = DAY.test(to || "") ? to : fromMin(toMin(a) + 6 * 1440).slice(0, 10);
  const { results: requests } = await db(c).prepare(
    "SELECT * FROM class_bookings WHERE status = 'requested' ORDER BY created_at",
  ).all();
  const { results: sessions } = await db(c).prepare(
    `SELECT * FROM class_bookings WHERE status = 'booked' AND starts_at >= ? AND starts_at < ?
      ORDER BY starts_at, course_id, student_email`,
  ).bind(`${a}T00:00`, `${fromMin(toMin(z) + 1440).slice(0, 10)}T00:00`).all();
  const open = (requests || []).filter((b) => inScope(scope, b));
  const bids = await bidsFor(c, open.map((b) => b.id), scope);
  return {
    ok: true, from: a, to: z,
    requests: open.map((b) => ({ ...view(c.config, b), bids: bids[b.id] || [] })),
    sessions: (sessions || []).filter((b) => inScope(scope, b)).map((b) => view(c.config, b)),
  };
}

/* Open times for a course at a studio, with who would teach, and every
   instructor who teaches it there (for "Change instructor"). */
export async function slots(c, { courseId, locationId, from, days = 14, instructorId = null, scope = null } = {}) {
  const config = c.config;
  if (!config.courses[courseId]) return no(400, "Unknown course");
  if (!(config.studios || {})[locationId]) return no(400, "That studio can't be booked online yet");
  if (scope && !inScope(scope, { course_id: courseId, location_id: locationId })) return no(403, "That is not one of your courses");
  await ensureTable(db(c));
  const now = torontoNow();
  const start = DAY.test(from || "") ? from : now.slice(0, 10);
  const teachers = teachersFor(config, courseId, locationId);
  if (instructorId && !teachers.includes(instructorId)) return no(400, "That instructor doesn't teach this course there");
  const found = findSlots({ config: instructorId ? onlyTeacher(config, instructorId) : config, courseId, locationId, from: start,
    days: Math.min(Math.max(Number(days) || 14, 1), 31), now, bookings: await liveBookings(db(c)), busy: {}, hours: hoursOf(config) });
  return {
    ok: true,
    slots: found.map((s) => ({ start: s.start, end: s.end, room: s.room, join: s.join,
      instructorId: s.instructorId, instructor: instructorName(config, s.instructorId) })),
    teachers: teachers.map((id) => ({ id, name: instructorName(config, id) })),
  };
}

/* ------------------------------------------------------------ changing */

/* A request becomes booked sessions: the times chosen (one per session in
   the course's plan), at a studio, with an instructor (or the engine's
   pick). The request is kept, marked approved, as the record of who
   decided. */
export async function approve(c, { id, starts, locationId, instructorId = null, scope = null, canOverride = false, actor = "", bidId = null } = {}) {
  const config = c.config;
  if (scope) return no(403, "Bid on this class instead: an administrator or staff confirms it");
  const req = await rowById(c, id);
  if (!req || req.status !== "requested") return no(404, "That request isn't waiting any more");
  const studio = (locationId || (req.location_id !== "any" ? req.location_id : "")) || "";
  if (!(config.studios || {})[studio]) return no(400, "Choose the studio");
  if (scope && !(scope.locationIds || []).includes(studio)) return no(403, "That is not one of your studios");
  if (instructorId && !teachersFor(config, req.course_id, studio).includes(instructorId)) return no(400, "That instructor doesn't teach this course there");
  const list = (Array.isArray(starts) ? starts : []).filter((s) => typeof s === "string" && MOMENT.test(s)).sort();
  const problem = checkPlan(config, req.course_id, list);
  if (problem) return no(400, problem);

  const warnings = [];
  const rows = [];
  const live = await liveBookings(db(c));
  for (let i = 0; i < list.length; i++) {
    const slot = findSlots({ config: instructorId ? onlyTeacher(config, instructorId) : config, courseId: req.course_id, locationId: studio,
      from: list[i].slice(0, 10), days: 1, now: torontoNow(), bookings: live, busy: {}, hours: hoursOf(config) }).find((s) => s.start === list[i]);
    let room, teacher;
    if (slot) { room = slot.room; teacher = slot.instructorId; }
    else if (canOverride) {
      room = (roomsFor(config, req.course_id, studio)[0] || {}).room || null;
      teacher = instructorId || null;
      warnings.push(`${list[i].replace("T", " at ")} was booked over a clash or the notice period`);
    } else return no(409, `${list[i].replace("T", " at ")} isn't free. Choose another time.`);
    const end = slot ? slot.end : endOf(config, req.course_id, list[i]);
    live.push({ id: `pending-${i}`, courseId: req.course_id, locationId: studio, room, instructorId: teacher, start: list[i], end, students: 1 });
    rows.push({ id: crypto.randomUUID(), course_id: req.course_id, location_id: studio, room, instructor_id: teacher,
      starts_at: list[i], ends_at: end, session_no: i + 1, student_email: req.student_email, student_name: req.student_name });
  }
  const at = new Date().toISOString();
  const by = text(actor, 254) || "staff";
  const d = db(c);
  await d.batch([
    ...rows.map((r) => d.prepare(
      `INSERT INTO class_bookings (id, created_at, plan_id, course_id, location_id, room, instructor_id, starts_at, ends_at,
         session_no, student_email, student_name, status, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?)`,
    ).bind(r.id, at, req.id, r.course_id, r.location_id, r.room, r.instructor_id, r.starts_at, r.ends_at, r.session_no,
           r.student_email, r.student_name, by, at)),
    d.prepare("UPDATE class_bookings SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'requested'").bind(by, at, req.id),
  ]);
  const passed = await passBids(c, req.id, { chosen: bidId, by, at });
  await email(c, "confirmed", rows);
  return { ok: true, planId: req.id, passed, sessions: rows.map((r) => view(config, { ...r, plan_id: req.id, status: "booked", created_at: at })), warnings };
}

/* One student's session moves to another time (and optionally another
   instructor, or for administrators and staff another studio: "Edit
   session"). Their other sessions stay as they are. notify: false saves the
   change without emailing the student. */
export async function rebook(c, { id, start, instructorId = null, locationId = null, scope = null, canOverride = false, actor = "", notify = true } = {}) {
  const config = c.config;
  const row = await rowById(c, id);
  if (!row || row.status !== "booked") return no(404, "That session isn't booked any more");
  if (!inScope(scope, row)) return no(403, "That is not one of your courses");
  if (typeof start !== "string" || !MOMENT.test(start)) return no(400, "Choose the new time");
  const studio = locationId || row.location_id;
  if (studio !== row.location_id) {
    if (scope) return no(403, "An administrator or staff moves a session to another studio");
    if (!(config.studios || {})[studio]) return no(400, "That studio can't be booked online yet");
  }
  const teacher = instructorId || null;
  if (teacher && !teachersFor(config, row.course_id, studio).includes(teacher)) return no(400, "That instructor doesn't teach this course there");
  if (start === row.starts_at && studio === row.location_id && (!teacher || teacher === row.instructor_id)) {
    return { ok: true, unchanged: true, emailed: false, session: view(config, row), warnings: [] };
  }
  const slot = await offered(c, { courseId: row.course_id, locationId: studio, start, instructorId: teacher, leaveOut: [row.id] });
  const warnings = [];
  if (!slot) {
    if (!canOverride) return no(409, `${start.replace("T", " at ")} isn't free. Choose another time.`);
    warnings.push(`${start.replace("T", " at ")} was booked over a clash or the notice period`);
  }
  const moved = {
    ...row, location_id: studio, starts_at: start, ends_at: slot ? slot.end : endOf(config, row.course_id, start),
    room: slot ? slot.room : (studio === row.location_id ? row.room : ((roomsFor(config, row.course_id, studio)[0] || {}).room || null)),
    instructor_id: slot ? slot.instructorId : (teacher || row.instructor_id),
  };
  const at = new Date().toISOString();
  await db(c).prepare(
    "UPDATE class_bookings SET location_id = ?, starts_at = ?, ends_at = ?, room = ?, instructor_id = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'booked'",
  ).bind(moved.location_id, moved.starts_at, moved.ends_at, moved.room, moved.instructor_id, text(actor, 254) || "staff", at, row.id).run();
  const emailed = notify !== false;
  if (emailed) await email(c, "changed", [moved], { was: { start: row.starts_at, end: row.ends_at } });
  return { ok: true, session: view(config, moved), warnings, emailed };
}

/* A session (or a student's whole course plan, whole = true) is cancelled. */
export async function cancel(c, { id, whole = false, reason = "", scope = null, actor = "", notify = true } = {}) {
  const row = await rowById(c, id);
  if (!row || row.status !== "booked") return no(404, "That session isn't booked any more");
  if (!inScope(scope, row)) return no(403, "That is not one of your courses");
  const d = db(c);
  const rows = whole
    ? ((await d.prepare("SELECT * FROM class_bookings WHERE plan_id = ? AND student_email = ? AND status = 'booked' ORDER BY starts_at")
        .bind(row.plan_id, row.student_email).all()).results || [row])
    : [row];
  const at = new Date().toISOString();
  const by = text(actor, 254) || "staff";
  const why = text(reason, 300);
  await d.batch(rows.map((r) => d.prepare(
    `UPDATE class_bookings SET status = 'cancelled', decided_by = ?, decided_at = ?,
       note = CASE WHEN ? = '' THEN note ELSE trim(coalesce(note,'') || ' [cancelled: ' || ? || ']') END
     WHERE id = ? AND status = 'booked'`,
  ).bind(by, at, why, why, r.id)));
  const emailed = notify !== false;
  if (emailed) await email(c, "cancelled", rows, { reason: why });
  return { ok: true, cancelled: rows.length, emailed };
}

/* Who teaches a session. It is set for everybody in that session (a
   workshop, or students who joined one class), and each of them is told. */
export async function assign(c, { id, instructorId, scope = null, canOverride = false, actor = "", notify = true } = {}) {
  const config = c.config;
  const row = await rowById(c, id);
  if (!row || row.status !== "booked") return no(404, "That session isn't booked any more");
  if (!inScope(scope, row)) return no(403, "That is not one of your courses");
  if (!instructorId || !teachersFor(config, row.course_id, row.location_id).includes(instructorId)) {
    return no(400, "That instructor doesn't teach this course there");
  }
  const group = await sessionOf(c, row);
  const live = (await liveBookings(db(c))).filter((b) => !(b.courseId === row.course_id && b.locationId === row.location_id
    && (b.room || "") === (row.room || "") && b.start === row.starts_at && b.end === row.ends_at));
  /* Free then: in their hours and not teaching anything else at that time. */
  const ok = findSlots({ config: onlyTeacher(config, instructorId), courseId: row.course_id, locationId: row.location_id,
    /* "now" just before the notice period, so notice never blocks a change
       of instructor on a session that is already booked. */
    from: row.starts_at.slice(0, 10), days: 1,
    now: fromMin(toMin(row.starts_at) - ((config.rules || {}).minNoticeHours ?? 24) * 60 - 60),
    bookings: live, busy: {}, hours: hoursOf(config) })
    .some((s) => s.start === row.starts_at);
  const warnings = [];
  if (!ok) {
    if (!canOverride) return no(409, `${instructorName(config, instructorId)} isn't free then`);
    warnings.push(`${instructorName(config, instructorId)} was assigned outside their hours or over another class`);
  }
  const at = new Date().toISOString();
  const by = text(actor, 254) || "staff";
  const d = db(c);
  await d.batch(group.map((r) => d.prepare(
    "UPDATE class_bookings SET instructor_id = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'booked'",
  ).bind(instructorId, by, at, r.id)));
  const emailed = notify !== false;
  if (emailed) for (const r of group) await email(c, "changed", [{ ...r, instructor_id: instructorId }]);
  return { ok: true, students: group.length, warnings, emailed };
}

/* A request nobody can take: closed, and the student told to pick again. */
export async function decline(c, { id, reason = "", scope = null, actor = "" } = {}) {
  const req = await rowById(c, id);
  if (!req || req.status !== "requested") return no(404, "That request isn't waiting any more");
  if (!inScope(scope, req)) return no(403, "That is not one of your courses");
  const why = text(reason, 300);
  const at = new Date().toISOString();
  await db(c).prepare(
    `UPDATE class_bookings SET status = 'declined', decided_by = ?, decided_at = ?,
       note = CASE WHEN ? = '' THEN note ELSE trim(coalesce(note,'') || ' [declined: ' || ? || ']') END
     WHERE id = ? AND status = 'requested'`,
  ).bind(text(actor, 254) || "staff", at, why, why, req.id).run();
  const passed = await passBids(c, req.id, { by: text(actor, 254) || "staff", at });
  await email(c, "declined", [req], { reason: why, wishes: req.wishes ? JSON.parse(req.wishes) : [] });
  return { ok: true, passed };
}

/* ------------------------------------------------------------ bids */

const wishesOf = (req) => { try { return JSON.parse(req.wishes || "[]") || []; } catch (e) { return []; } };

/* An instructor offers to teach a request: their courses and studios only.
   Bidding again updates the note (and reopens a withdrawn bid). */
export async function bid(c, { id, note = "", scope = null } = {}) {
  if (!scope || !scope.instructorId) return no(403, "Only an instructor can bid");
  const req = await rowById(c, id);
  if (!req || req.status !== "requested") return no(404, "That request isn't waiting any more");
  if (!inScope(scope, req)) return no(403, "That is not one of your courses");
  const studios = req.location_id === "any" ? (scope.locationIds || []) : [req.location_id];
  if (!studios.some((l) => teachersFor(c.config, req.course_id, l).includes(scope.instructorId))) {
    return no(403, "You aren't set up to teach this course there");
  }
  await ensureTable(db(c));
  const at = new Date().toISOString();
  const words = text(note, 500);
  const d = db(c);
  const had = await d.prepare("SELECT id, status FROM class_bids WHERE request_id = ? AND instructor_id = ?").bind(req.id, scope.instructorId).first();
  if (had && had.status !== "open" && had.status !== "withdrawn") return no(409, "This request has already been decided");
  if (had) await d.prepare("UPDATE class_bids SET note = ?, status = 'open', created_at = ? WHERE id = ?").bind(words || null, at, had.id).run();
  else await d.prepare("INSERT INTO class_bids (id, request_id, instructor_id, note, status, created_at) VALUES (?, ?, ?, ?, 'open', ?)")
    .bind(crypto.randomUUID(), req.id, scope.instructorId, words || null, at).run();
  return { ok: true, request: view(c.config, req), instructor: instructorName(c.config, scope.instructorId) };
}

export async function withdrawBid(c, { id, scope = null } = {}) {
  if (!scope || !scope.instructorId) return no(403, "Only an instructor can withdraw a bid");
  await ensureTable(db(c));
  const r = await db(c).prepare("UPDATE class_bids SET status = 'withdrawn' WHERE request_id = ? AND instructor_id = ? AND status = 'open'")
    .bind(id, scope.instructorId).run();
  return r && (r.changes ?? r.meta?.changes) ? { ok: true } : no(404, "You have no open bid on that request");
}

/* An administrator or staff account picks a bid: the request is booked with
   that instructor. Open times go through approve() (the engine's checks); a
   dated class is booked as its one session, joining any students already in
   it, and refused only if the instructor is teaching something else then. */
export async function approveBid(c, { id, bidId, scope = null, canOverride = false, actor = "" } = {}) {
  if (scope) return no(403, "An administrator or staff confirms bids");
  const req = await rowById(c, id);
  if (!req || req.status !== "requested") return no(404, "That request isn't waiting any more");
  await ensureTable(db(c));
  const b = await db(c).prepare("SELECT * FROM class_bids WHERE id = ? AND request_id = ?").bind(String(bidId || ""), req.id).first();
  if (!b || b.status !== "open") return no(404, "That bid isn't open any more");
  const wishes = wishesOf(req);
  const k = wishes[0] && wishes[0].classId ? wishes[0] : null;
  let r;
  if (!k) {
    r = await approve(c, { id: req.id, starts: wishes.map((w) => `${w.date}T${w.time}`), locationId: req.location_id,
      instructorId: b.instructor_id, canOverride, actor, bidId: b.id });
  } else {
    const config = c.config;
    const start = `${k.date}T${k.time}`, end = `${k.endDate || k.date}T${k.end}`;
    if (!MOMENT.test(start) || !MOMENT.test(end)) return no(400, "That class has no times");
    const warnings = [];
    const busy = (await liveBookings(db(c))).some((x) => x.instructorId === b.instructor_id && x.start < end && start < x.end
      && !(x.courseId === req.course_id && x.locationId === req.location_id && x.start === start && x.end === end));
    if (busy) {
      if (!canOverride) return no(409, `${instructorName(config, b.instructor_id)} is teaching something else then`);
      warnings.push(`${instructorName(config, b.instructor_id)} was booked over another class`);
    }
    const same = await db(c).prepare(
      "SELECT room, instructor_id FROM class_bookings WHERE status = 'booked' AND course_id = ? AND location_id = ? AND starts_at = ? AND ends_at = ? LIMIT 1",
    ).bind(req.course_id, req.location_id, start, end).first();
    if (same && same.instructor_id && same.instructor_id !== b.instructor_id) {
      warnings.push(`Other students in this class are with ${instructorName(config, same.instructor_id)}`);
    }
    const room = same ? same.room : (((config.studios || {})[req.location_id] && roomsFor(config, req.course_id, req.location_id)[0]) || {}).room || null;
    const at = new Date().toISOString();
    const by = text(actor, 254) || "staff";
    const row = { id: crypto.randomUUID(), course_id: req.course_id, location_id: req.location_id, room, instructor_id: b.instructor_id,
      starts_at: start, ends_at: end, session_no: 1, student_email: req.student_email, student_name: req.student_name };
    const d = db(c);
    await d.batch([
      d.prepare(`INSERT INTO class_bookings (id, created_at, plan_id, course_id, location_id, room, instructor_id, starts_at, ends_at,
         session_no, student_email, student_name, status, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'booked', ?, ?)`)
        .bind(row.id, at, req.id, row.course_id, row.location_id, row.room, row.instructor_id, start, end, row.student_email, row.student_name, by, at),
      d.prepare("UPDATE class_bookings SET status = 'approved', decided_by = ?, decided_at = ? WHERE id = ? AND status = 'requested'").bind(by, at, req.id),
    ]);
    const passed = await passBids(c, req.id, { chosen: b.id, by, at });
    await email(c, "confirmed", [row]);
    r = { ok: true, planId: req.id, passed, sessions: [view(config, { ...row, plan_id: req.id, status: "booked", created_at: at })], warnings };
  }
  if (r.error) return r;
  const at = new Date().toISOString();
  await db(c).prepare("UPDATE class_bids SET status = 'chosen', decided_by = ?, decided_at = ? WHERE id = ?").bind(text(actor, 254) || "staff", at, b.id).run();
  return { ...r, chosen: { instructorId: b.instructor_id, name: instructorName(c.config, b.instructor_id) } };
}
