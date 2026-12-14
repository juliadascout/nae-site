/* The weekly numbers behind the ROI sheet (Dec 2026).

   Kalleigh, Isha and Jeff get a Google Sheet that adds a row every Monday:
   ad spend, leads, enrolments by channel, revenue and students per class.
   The sheet's own script (docs/roi-sheet/Code.gs) asks this endpoint for the
   numbers that live here, in the sales database, so nobody exports a CSV.

   GET /api/roi/weekly?from=YYYY-MM-DD&to=YYYY-MM-DD
     Authorization: Bearer <ROI_TOKEN>
   from and to are Mondays (Ontario); to is not included. Without them: the
   last complete week. At most 60 weeks a call.

   Counts only, never a name or an address: the sheet is shared with people
   who have no business reading who bought what. The classes list names the
   course, the studio and the instructor, and counts the students.

   ROI_TOKEN is a Worker secret (npx wrangler secret put ROI_TOKEN). Unset,
   this answers 404, as if it did not exist. */

import { CHANNELS } from "./channel.js";

export const ROI_PATH = "/api/roi/weekly";
const TZ = "America/Toronto";
const MAX_WEEKS = 60;
const DAY = 86400e3;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

function same(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* Minutes Ontario is ahead of UTC at an instant (negative: -300 in winter). */
function offsetMinutes(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - ms) / 60000);
}

/* Midnight in Ontario at the start of a day, as a UTC ISO string: what
   created_at columns (UTC) are compared with. */
export function ontarioMidnight(day) {
  const noon = Date.parse(`${day}T12:00:00Z`);
  return new Date(Date.parse(`${day}T00:00:00Z`) - offsetMinutes(noon) * 60000).toISOString();
}

const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (day, n) => ymd(Date.parse(`${day}T00:00:00Z`) + n * DAY);
const isMonday = (day) => /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(`${day}T00:00:00Z`).getUTCDay() === 1;

/* The Monday that starts the week holding this instant, in Ontario. */
export function mondayOf(ms) {
  const local = ymd(ms + offsetMinutes(ms) * 60000);
  const dow = new Date(`${local}T00:00:00Z`).getUTCDay();
  return addDays(local, -((dow + 6) % 7));
}

/* "$1,234.50" or "1234.5" or "900 + kit" -> the first amount, or 0. */
const amount = (v) => {
  const m = String(v == null ? "" : v).replace(/,/g, "").match(/\d+(\.\d+)?/);
  return m ? Number(m[0]) : 0;
};
const round2 = (n) => Math.round(n * 100) / 100;

async function all(db, sql, ...args) {
  try { return (await db.prepare(sql).bind(...args).all()).results || []; }
  catch (e) { console.error("roi:", e.message); return null; }
}

export async function weekly(env, { from, to }, { catalogue = {}, bookingConfig = {} } = {}) {
  const db = env.ENROLMENTS;
  const a = ontarioMidnight(from), b = ontarioMidnight(to);
  const weeks = [];
  for (let d = from; d < to; d = addDays(d, 7)) weeks.push(d);
  const weekOf = (iso) => mondayOf(Date.parse(iso));
  const blank = () => Object.fromEntries(Object.keys(CHANNELS).map((k) => [k, 0]));
  const out = Object.fromEntries(weeks.map((w) => [w, {
    week: w,
    leads: { total: 0, by: blank() },
    enrolments: { total: 0, by: blank(), revenue: 0, revenueBy: blank(), refunded: 0, refundedAmount: 0 },
    otherPayments: { count: 0, amount: 0 },
    classes: { run: 0, students: 0 },
  }]));
  const ch = (v) => (Object.hasOwn(CHANNELS, v || "") ? v : "unknown");

  /* New people: everyone who first reached NAE that week, by any form or a
     checkout. Not the old contact lists brought in (import, paypal), and not
     a staff test purchase's made-up student. */
  const leads = await all(db,
    `SELECT l.created_at, l.channel FROM leads l
      WHERE l.created_at >= ? AND l.created_at < ? AND l.source NOT IN ('import', 'paypal')
        AND NOT EXISTS (SELECT 1 FROM lead_events e WHERE e.lead_id = l.id AND e.kind = 'test purchase')`, a, b);
  for (const r of leads || []) {
    const w = out[weekOf(r.created_at)]; if (!w) continue;
    w.leads.total++; w.leads.by[ch(r.channel)]++;
  }

  /* Paid on the website. Revenue is what NAE keeps: the total less HST. A sale
     refunded since is counted as refunded, not as revenue. */
  const sales = await all(db,
    `SELECT created_at, channel, stage, total, tax FROM enrolments
      WHERE created_at >= ? AND created_at < ? AND provider <> 'simulated'`, a, b);
  for (const r of sales || []) {
    const w = out[weekOf(r.created_at)]; if (!w) continue;
    const net = round2((Number(r.total) || 0) - (Number(r.tax) || 0));
    if (r.stage === "paid") {
      const c = ch(r.channel);
      w.enrolments.total++; w.enrolments.by[c]++;
      w.enrolments.revenue = round2(w.enrolments.revenue + net);
      w.enrolments.revenueBy[c] = round2(w.enrolments.revenueBy[c] + net);
    } else if (r.stage === "refunded") {
      w.enrolments.refunded++; w.enrolments.refundedAmount = round2(w.enrolments.refundedAmount + net);
    }
  }

  /* Paid some other way (e-transfer, an invoice) and marked paid in the apps
     by staff. No channel: nobody recorded one. */
  const other = await all(db,
    `SELECT created_at, cost FROM student_courses
      WHERE created_at >= ? AND created_at < ? AND source = 'manual' AND paid = 'yes'`, a, b);
  for (const r of other || []) {
    const w = out[weekOf(r.created_at)]; if (!w) continue;
    w.otherPayments.count++; w.otherPayments.amount = round2(w.otherPayments.amount + amount(r.cost));
  }

  /* Classes that ran: booked sessions, grouped by course, place and start
     time, so a session with three students is one class of three. Test
     bookings (note "TEST ...") left out. starts_at is Ontario wall clock. */
  const sessions = await all(db,
    `SELECT course_id, location_id, instructor_id, substr(starts_at, 1, 16) AS at,
            COUNT(DISTINCT lower(student_email)) AS students
       FROM class_bookings
      WHERE status = 'booked' AND starts_at >= ? AND starts_at < ?
        AND (note IS NULL OR note NOT LIKE 'TEST %')
      GROUP BY course_id, location_id, substr(starts_at, 1, 16)
      ORDER BY at`, from, to);
  const courses = { ...(bookingConfig.courses || {}), ...(catalogue.courses || {}) };
  const places = { ...(bookingConfig.locationNames || {}) };
  for (const [k, v] of Object.entries(catalogue.studios || {})) places[k] = v.name || places[k];
  const people = bookingConfig.instructors || {};
  const classes = [];
  for (const r of sessions || []) {
    const day = r.at.slice(0, 10);
    const w = out[mondayOf(Date.parse(`${day}T12:00:00Z`))]; if (!w) continue;
    w.classes.run++; w.classes.students += Number(r.students) || 0;
    classes.push({
      week: w.week, date: day, time: r.at.slice(11, 16),
      course: (courses[r.course_id] || {}).name || r.course_id,
      location: places[r.location_id] || r.location_id,
      instructor: r.instructor_id ? ((people[r.instructor_id] || {}).name || r.instructor_id) : "",
      students: Number(r.students) || 0,
    });
  }

  return {
    from, to, timezone: TZ, generated: new Date().toISOString(),
    channels: CHANNELS,
    /* Which parts could not be read, so the sheet says "missing", not 0. */
    missing: [leads ? null : "leads", sales ? null : "enrolments", other ? null : "otherPayments", sessions ? null : "classes"].filter(Boolean),
    weeks: weeks.map((w) => out[w]),
    classes,
  };
}

export async function handleRoi(request, env, url, opts) {
  const token = env.ROI_TOKEN;
  if (!token) return json({ error: "No such endpoint" }, 404);
  const auth = request.headers.get("authorization") || "";
  if (!same(auth, `Bearer ${token}`)) return json({ error: "Not allowed" }, 401);
  if (request.method !== "GET") return json({ error: "GET only" }, 405);
  if (!env.ENROLMENTS) return json({ error: "No database" }, 503);

  const thisWeek = mondayOf(Date.now());
  const to = url.searchParams.get("to") || thisWeek;
  const from = url.searchParams.get("from") || addDays(to, -7);
  if (!isMonday(from) || !isMonday(to) || from >= to) return json({ error: "from and to must be Mondays, from before to" }, 400);
  if ((Date.parse(to) - Date.parse(from)) / (7 * DAY) > MAX_WEEKS) return json({ error: `At most ${MAX_WEEKS} weeks` }, 400);
  return json(await weekly(env, { from, to }, opts));
}
