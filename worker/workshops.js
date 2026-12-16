import { roomsFor } from "./booking-engine.js";
import { ensureTable, studioName, tell, torontoNow } from "./booking.js";
import { workshopDays, whenText } from "./blackfriday.js";

/* Prescheduled workshops, editable in the apps (Julia, 7 Dec 2026:
   "prescheduled need to be able to be modified too").

   The list used to live only in content/classes.json, so changing a date, a
   time, a studio or a price took a code change and a deploy. It now lives in
   the nae-enrolments database (table workshops). The build's list
   (worker/classes.json) is only the first copy: any id the table has not
   seen is added once, exactly as built; after that the table is what counts.
   A deploy never overwrites an edit, and a workshop removed in the apps is
   kept as removed, so the next deploy does not bring it back. Kalleigh's
   dates, times and prices are therefore copied in once and never replaced.

   Everything that sells or shows a workshop reads the live list:
     - /classes/ (index.js swaps the built cards for live ones; liveCards)
     - checkout and the Stripe webhook (prices.workshops -> liveCatalogue)
     - the student's "Upcoming classes" picker (booking.js, liveClasses)
   If the table cannot be read, the built list is used, as before.

   The apps (nae-inc worker/students.js, through the Booking entrypoint) list
   them (listWorkshops), and administrators and staff save or remove them
   (saveWorkshop, removeWorkshop). Moving a workshop that students have paid
   for moves their booked sessions with it and emails each of them, the same
   "changed" email as a moved session. reason "minimum": it moves because it
   didn't reach 2 students, and their email says so (the 2-student minimum,
   below). */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HM = /^([01]\d|2[0-3]):[0-5]\d$/;
const no = (status, error) => ({ error, status });
const text = (v, max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS workshops (
     id          TEXT PRIMARY KEY,
     course_id   TEXT NOT NULL,
     studio      TEXT,                 -- nae-data location id; null = not published yet
     date        TEXT NOT NULL,        -- first day, Ontario, YYYY-MM-DD
     end_date    TEXT,                 -- last day of a multi-day workshop
     start       TEXT,                 -- Ontario wall clock HH:MM; null = not published yet
     end_time    TEXT,
     venue       TEXT,                 -- a pop-up's salon, e.g. "Carone's Boutique"; null = the studio itself
     promo       REAL,                 -- the workshop price; null = the course's own price and checkout
     hidden      INTEGER NOT NULL DEFAULT 0,   -- kept, but not on the website
     removed     INTEGER NOT NULL DEFAULT 0,   -- deleted in the apps; never seeded again
     created_at  TEXT NOT NULL,
     updated_at  TEXT,
     updated_by  TEXT                  -- account email of the last edit; null = as first built
   )`,
  "CREATE INDEX IF NOT EXISTS workshops_date ON workshops(date)",
  /* The 2-student minimum (Julia, 14 Dec 2026): a workshop someone chose to
     run anyway, so the daily check stops flagging it. */
  `CREATE TABLE IF NOT EXISTS workshop_minimum (
     id             TEXT PRIMARY KEY,    -- workshops.id
     run_anyway_at  TEXT NOT NULL,
     run_anyway_by  TEXT
   )`,
];

/* Made and seeded once per database per Worker instance. */
const done = new WeakMap();
async function ensureWorkshops(db, seed) {
  if (!done.has(db)) {
    const p = (async () => {
      await db.batch(SCHEMA.map((q) => db.prepare(q)));
      /* Add any built workshop the table has never had. INSERT OR IGNORE
         never touches a row that is there, edited or removed. */
      const at = new Date().toISOString();
      const rows = ((seed && seed.classes) || []).filter((k) => k && k.id && k.courseId && DAY.test(k.date || ""));
      if (rows.length) {
        await db.batch(rows.map((k) => db.prepare(
          `INSERT OR IGNORE INTO workshops (id, course_id, studio, date, end_date, start, end_time, venue, promo, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(k.id, k.courseId, k.studio || null, k.date, k.endDate || null, k.start || null, k.end || null,
          k.venue || null, typeof k.promo === "number" ? k.promo : null, at)));
      }
    })();
    done.set(db, p);
    p.catch(() => done.delete(db));
  }
  await done.get(db);
}

const fromRow = (r) => ({
  id: r.id, courseId: r.course_id, studio: r.studio || null, date: r.date, endDate: r.end_date || null,
  start: r.start || null, end: r.end_time || null, venue: r.venue || null, promo: r.promo == null ? null : Number(r.promo),
  hidden: !!r.hidden, removed: !!r.removed, updatedAt: r.updated_at || null, updatedBy: r.updated_by || null,
});

/* Every workshop, removed ones too (a payment made just before a removal
   still has to find its workshop). */
export async function readWorkshops(db, seed) {
  await ensureWorkshops(db, seed);
  const { results } = await db.prepare("SELECT * FROM workshops ORDER BY date, start, rowid").all();
  return (results || []).map(fromRow);
}

export const isReady = (k) => !!(k.studio && k.start && k.end);
const onSite = (k) => !k.hidden && !k.removed && isReady(k);

/* An Ontario wall-clock time as a UTC ISO string (build.py _ontario_utc). */
export function ontarioUtc(day, hm) {
  const guess = Date.parse(`${day}T${hm}:00Z`);
  const shown = Date.parse(`${torontoNow(new Date(guess))}:00Z`);
  return new Date(guess - (shown - guess)).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/* A workshop with a price below the course's, as a checkout offer (the shape
   build.py class_offers makes). A hidden or removed one is still listed, marked
   closed, so the webhook can finish a payment made before the change; it
   cannot be bought (blackfriday.js offerQuote). */
function offerOf(catalogue, k) {
  const c = (catalogue.courses || {})[k.courseId];
  if (!c || !isReady(k) || !(k.promo > 0 && k.promo < c.price)) return null;
  return {
    id: k.id, courseId: k.courseId, title: c.name, date: k.date, endDate: k.endDate || null, start: k.start, end: k.end,
    price: k.promo, locations: [k.studio], kit: true, ends: ontarioUtc(k.date, k.start), venue: k.venue || null,
    ...(onSite(k) ? {} : { closed: true }),
  };
}

/* prices.json with the live workshops in place of the built ones. */
export function liveCatalogue(catalogue, rows) {
  return { ...catalogue, workshops: rows.map((k) => offerOf(catalogue, k)).filter(Boolean) };
}

/* The list booking.js offers students (the built worker/classes.json shape). */
export function liveClasses(rows) {
  return { classes: rows.filter(onSite).map((k) => ({ id: k.id, courseId: k.courseId, studio: k.studio, date: k.date,
    endDate: k.endDate, start: k.start, end: k.end, promo: k.promo, venue: k.venue || null })) };
}

/* The live catalogue and classes for one request; the built ones if the
   database cannot be read, so a database problem never takes checkout down. */
export async function loadLive(env, catalogue, seed) {
  if (!env || !env.ENROLMENTS) return { catalogue, classes: seed, rows: null };
  try {
    const rows = await readWorkshops(env.ENROLMENTS, seed);
    return { catalogue: liveCatalogue(catalogue, rows), classes: liveClasses(rows), rows };
  } catch (e) {
    console.error("workshops: using the built list:", e && e.message);
    return { catalogue, classes: seed, rows: null };
  }
}

/* ------------------------------------------------------------ /classes/ */

const E = (s) => String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const money = (n) => "$" + Math.trunc(Number(n) || 0).toLocaleString("en-US");
const clock = (hm) => { const h = +hm.slice(0, 2); return `${h % 12 || 12}:${hm.slice(3, 5)} ${h < 12 ? "am" : "pm"}`; };
const fmt = (d, opts) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...opts }).format(new Date(`${d}T12:00:00Z`));

/* "Tuesday, December 8" or "December 18 to 20" (build.py _class_when). */
function cardDay(k) {
  if (!k.endDate || k.endDate === k.date) return fmt(k.date, { weekday: "long", month: "long", day: "numeric" });
  const same = k.endDate.slice(0, 7) === k.date.slice(0, 7);
  return `${fmt(k.date, { month: "long", day: "numeric" })} to ${same ? String(+k.endDate.slice(8)) : fmt(k.endDate, { month: "long", day: "numeric" })}`;
}

/* Under each Reserve My Spot button (build.py MIN_SHORT, the 2-student minimum). */
const MIN_SHORT = "Runs with at least 2 students.";

/* The cards build.py page_classes makes, from the live list. */
export function liveCards(catalogue, rows, today = torontoNow().slice(0, 10),
  empty = "No dated classes are open right now. New dates are added here as they are set.") {
  const live = liveCatalogue(catalogue, rows);
  const offers = new Map(live.workshops.filter((o) => !o.closed).map((o) => [o.id, o]));
  const cards = rows.filter((k) => onSite(k) && (k.endDate || k.date) >= today && (catalogue.courses || {})[k.courseId])
        .map((k) => {
      const c = catalogue.courses[k.courseId];
      const city = ((catalogue.studios || {})[k.studio] || {}).name || "";
      /* A pop-up at an instructor's own salon: "Pop-up at Carone's Boutique, St. Catharines". */
      const studio = k.venue ? `Pop-up at ${k.venue}, ${city}` : city;
      const o = offers.get(k.id);
      const kit = c.hasKit && c.kitCost
        ? `<label class="agree"><input type="checkbox" data-kit><span>Add the kit (+${money(c.kitCost)}, yours to keep)</span></label>` : "";
      const buy = o
        ? `<p class="bf-price"><b class="tnum">${money(o.price)}</b> <span>+ HST</span></p>
        <p class="bf-was">Workshop price for this date &middot; regular ${money(c.price)}</p>
        <input type="hidden" data-studio value="${E(k.studio)}">
        ${kit}
        <button class="btn btn-p bf-go" type="button" data-go>Reserve My Spot</button>
        <a class="bf-more" href="/courses/${E(c.slug)}/">About this course</a>
        <p class="bf-min">${E(MIN_SHORT)}</p>`
        : `<p class="bf-price"><b class="tnum">${money(c.price)}</b> <span>+ HST</span></p>
        <a class="btn btn-p" href="/courses/${E(c.slug)}/">Enrol in this course</a>`;
      return `<article class="card bf-card" data-until="${E(k.endDate || k.date)}"${o ? ` data-offer="${E(k.id)}"` : ""}>
        <p class="bf-date">${E(cardDay(k))}</p>
        <h2>${E(c.name)}</h2>
        <p class="bf-time">${E(`${clock(k.start)} to ${clock(k.end)}`)}${k.endDate && k.endDate !== k.date ? " each day" : ""} &middot; ${E(studio)}</p>
        ${buy}
      </article>`;
    });
  return cards.length ? `<div class="bf-grid">${cards.join("")}</div>`
    : `<div class="card"><p>${E(empty)}</p></div>`;
}

/* The regional pages (build.py REGIONS) show the same cards, only for the
   studios near the region: <div data-live-classes data-studios="loc-stc,loc-nf">.
   The built list there says what to show when none are booked. */
export const isRegionPage = (path) => /^\/areas-served\/[a-z-]+\/?(index\.html)?$/.test(path);
const regionEmpty = (title) => `No workshops are booked near ${title} right now. New dates are added here as they are set.`;

/* /classes/ (and a regional page) as built, with the live cards in place of the built ones. */
export async function classesPage(request, env, catalogue, seed) {
  const page = await env.ASSETS.fetch(request);
  if (!page.ok || !(page.headers.get("content-type") || "").includes("text/html") || typeof HTMLRewriter === "undefined") return page;
  const { rows } = await loadLive(env, catalogue, seed);
  if (!rows) return page;
  const out = new HTMLRewriter().on("[data-live-classes]", { element(el) {
    const only = (el.getAttribute("data-studios") || "").split(",").filter(Boolean);
    /* As written in the page: "&amp;" may arrive still encoded. */
    const near = (el.getAttribute("data-near") || "").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
    const html = only.length
      ? liveCards(catalogue, rows.filter((k) => only.includes(k.studio)), undefined, near ? regionEmpty(near) : undefined)
      : liveCards(catalogue, rows);
    el.setInnerContent(html, { html: true });
  } }).transform(page);
  const headers = new Headers(out.headers);
  /* Edits show at once: no browser or edge copy of the old list. */
  headers.set("cache-control", "no-store");
  headers.delete("etag");
  return new Response(out.body, { status: out.status, headers });
}

/* ------------------------------------------------------------ the apps */

function db(c) {
  if (!c.env || !c.env.ENROLMENTS) throw Object.assign(new Error("Workshops are not available just now"), { status: 503 });
  return c.env.ENROLMENTS;
}
const seedOf = (c) => c.classes || { classes: [] };
const notes = (id) => [`Prescheduled workshop (${id})`, `TEST Prescheduled workshop (${id})`];

async function bookedIn(c, id) {
  await ensureTable(db(c));
  const [a, b] = notes(id);
  const { results } = await db(c).prepare(
    "SELECT * FROM class_bookings WHERE status = 'booked' AND (note = ? OR note = ?) ORDER BY student_email, starts_at",
  ).bind(a, b).all();
  return results || [];
}

/* Pop-ups (Julia, 7 Dec 2026): instructors teaching from their own salon.
   The studio stays the city's location (who teaches there, the room rules);
   the salon is named on the card and in the student's email. Suggestions
   only: the editor takes any salon name. No street address is published. */
export const POPUPS = [
  { studio: "loc-nf", venue: "Royal Elegance Beauty", instructor: "Tanisha" },
  { studio: "loc-stc", venue: "Carone's Boutique", instructor: "Carone" },
];

const inScope = (scope, k) => !scope || ((scope.courseIds || []).includes(k.courseId) && (scope.locationIds || []).includes(k.studio));

/* Every workshop with its course and studio names, the regular price and how
   many students are booked. An instructor (scope) sees the ones in their
   courses and studios, read-only, without prices. */
export async function listWorkshops(c, { scope = null, includeRemoved = false } = {}) {
  const rows = await readWorkshops(db(c), seedOf(c));
  await ensureTable(db(c));
  const { results } = await db(c).prepare(
    `SELECT note, student_email, max(student_name) AS name FROM class_bookings
      WHERE status = 'booked' AND note LIKE '%Prescheduled workshop (%' GROUP BY note, student_email`,
  ).all();
  const count = {}, names = {};
  for (const r of results || []) {
    const m = /\(([^)]+)\)$/.exec(r.note || "");
    if (!m) continue;
    count[m[1]] = (count[m[1]] || 0) + 1;
    (names[m[1]] = names[m[1]] || []).push(r.name || r.student_email);
  }
  const anyway = await runAnywayMap(c);
  const today = torontoNow().slice(0, 10);
  const courses = (c.catalogue && c.catalogue.courses) || {};
  const studios = (c.catalogue && c.catalogue.studios) || {};
  const out = rows.filter((k) => (includeRemoved || !k.removed) && inScope(scope, k)).map((k) => {
    const course = courses[k.courseId] || {};
    const row = { ...k, course: course.name || k.courseId, studioName: (studios[k.studio] || {}).name || "",
      students: count[k.id] || 0, published: onSite(k),
      ...minimumOf(k, count[k.id] || 0, anyway.get(k.id) || null, today) };
    if (!scope) { row.regular = course.price || null; row.studentNames = names[k.id] || []; }
    else { delete row.promo; delete row.updatedBy; if (row.runAnyway) delete row.runAnyway.by; }
    return row;
  });
  return {
    ok: true, workshops: out,
    /* What the editor offers: every course sold online and every studio. */
    ...(scope ? {} : {
      courses: Object.entries(courses).map(([id, x]) => ({ id, name: x.name, price: x.price })).sort((a, b) => a.name.localeCompare(b.name)),
      studios: Object.entries(studios).map(([id, x]) => ({ id, name: x.name })),
      venues: POPUPS,
    }),
  };
}

/* Checks a workshop from the apps; answers the clean row or { error }. */
export function checkWorkshop(catalogue, w) {
  const courses = (catalogue && catalogue.courses) || {}, studios = (catalogue && catalogue.studios) || {};
  const k = {
    courseId: text(w.courseId, 80), studio: text(w.studio, 40) || null, date: text(w.date, 10),
    endDate: text(w.endDate, 10) || null, start: text(w.start, 5) || null, end: text(w.end, 5) || null,
    venue: text(w.venue, 80) || null,
    promo: w.promo === "" || w.promo == null ? null : Number(w.promo), hidden: w.hidden === true,
  };
  if (!courses[k.courseId]) return no(400, "Choose the course");
  if (k.studio && !studios[k.studio]) return no(400, "Choose a studio");
  if (!DAY.test(k.date)) return no(400, "Choose the date");
  if (k.endDate === k.date) k.endDate = null;
  if (k.endDate && (!DAY.test(k.endDate) || k.endDate < k.date)) return no(400, "The last day can't be before the first day");
  if (k.endDate && (Date.parse(k.endDate) - Date.parse(k.date)) / 864e5 > 30) return no(400, "A workshop can run 31 days at most");
  if ((k.start && !HM.test(k.start)) || (k.end && !HM.test(k.end))) return no(400, "Times are like 10:00 or 15:30");
  if (!k.start !== !k.end) return no(400, "Give both the start and the end time");
  if (k.start && k.end <= k.start) return no(400, "The end time must be after the start time");
  if (k.promo != null) {
    if (!Number.isInteger(k.promo) || k.promo <= 0) return no(400, "The workshop price is whole dollars, like 300");
    const price = courses[k.courseId].price;
    if (!(k.promo < price)) return no(400, `The workshop price must be below the course's regular price (${money(price)}). Leave it empty to sell the course at its regular price.`);
  }
  return { ok: true, workshop: k };
}

const sameDays = (a, b) => workshopDays(a).length === workshopDays(b).length;

/* Add (no id) or change a workshop. Administrators and staff only: the apps
   pass no scope for them, and an instructor's scope is refused here too.
   Students already booked move with it: each of their days goes to the same
   day of the new dates, at the new times and studio, and each is emailed. */
export async function saveWorkshop(c, { workshop, scope = null, actor = "", reason = "" } = {}) {
  if (scope) return no(403, "Only administrators and staff can change prescheduled workshops");
  const w = workshop || {};
  const checked = checkWorkshop(c.catalogue, w);
  if (checked.error) return checked;
  const k = checked.workshop;
  const rows = await readWorkshops(db(c), seedOf(c));
  const at = new Date().toISOString();
  const by = text(actor, 254) || "staff";
  const id = text(w.id, 40);

  if (!id) {
    const fresh = `cls-${k.date}-${crypto.randomUUID().slice(0, 8)}`;
    await db(c).prepare(
      `INSERT INTO workshops (id, course_id, studio, date, end_date, start, end_time, venue, promo, hidden, created_at, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(fresh, k.courseId, k.studio, k.date, k.endDate, k.start, k.end, k.venue, k.promo, k.hidden ? 1 : 0, at, at, by).run();
    return { ok: true, workshop: { ...k, id: fresh, updatedAt: at, updatedBy: by }, moved: 0, warnings: [] };
  }

  const was = rows.find((x) => x.id === id && !x.removed);
  if (!was) return no(404, "That workshop isn't there any more");
  const booked = await bookedIn(c, id);
  const warnings = [];
  const moves = booked.length && (k.date !== was.date || (k.endDate || null) !== (was.endDate || null)
    || k.start !== was.start || k.end !== was.end || k.studio !== was.studio || (k.venue || null) !== (was.venue || null));
  if (booked.length) {
    if (k.courseId !== was.courseId) return no(409, "Students have paid for this workshop, so its course can't change. Add a new workshop instead.");
    if (!k.studio || !k.start) return no(409, "Students have paid for this workshop, so it needs a studio and times.");
    if (moves && !sameDays(k, was)) return no(409, "Students have paid for this workshop, so it must keep the same number of days. Move or cancel them in Students first.");
    if (k.hidden && !was.hidden) warnings.push("Hidden from the website. The students already booked stay booked.");
  }

  await db(c).prepare(
    `UPDATE workshops SET course_id = ?, studio = ?, date = ?, end_date = ?, start = ?, end_time = ?, venue = ?, promo = ?, hidden = ?,
       updated_at = ?, updated_by = ? WHERE id = ?`,
  ).bind(k.courseId, k.studio, k.date, k.endDate, k.start, k.end, k.venue, k.promo, k.hidden ? 1 : 0, at, by, id).run();

  const moved = moves ? await moveStudents(c, booked, k, { by, at, minimum: reason === "minimum" }) : 0;
  return { ok: true, workshop: { ...k, id, updatedAt: at, updatedBy: by }, moved, warnings };
}

/* Take a workshop off for good. Not while students are booked into it:
   they are moved or cancelled (and refunded) in Students first. */
export async function removeWorkshop(c, { id, scope = null, actor = "" } = {}) {
  if (scope) return no(403, "Only administrators and staff can change prescheduled workshops");
  const rows = await readWorkshops(db(c), seedOf(c));
  const was = rows.find((x) => x.id === id && !x.removed);
  if (!was) return no(404, "That workshop isn't there any more");
  const booked = await bookedIn(c, id);
  if (booked.length) {
    const n = new Set(booked.map((b) => b.student_email)).size;
    return no(409, `${n} student${n === 1 ? " is" : "s are"} booked into this workshop. Move or cancel them in Students first, or hide it from the website instead.`);
  }
  await db(c).prepare("UPDATE workshops SET removed = 1, updated_at = ?, updated_by = ? WHERE id = ?")
    .bind(new Date().toISOString(), text(actor, 254) || "staff", id).run();
  return { ok: true };
}

/* Moves every student booked into a workshop onto workshop k's days, times
   and studio, and emails each of them (unless notify is false). Each of a
   student's days goes to the same day of k. note: their bookings now belong
   to another workshop (combining), so they are filed under it. */
async function moveStudents(c, booked, k, { by, at, minimum = false, note = null, notify = true } = {}) {
  const days = workshopDays(k);
  const room = (c.config && c.config.courses && c.config.courses[k.courseId] && roomsFor(c.config, k.courseId, k.studio)[0] || {}).room || null;
  const byStudent = new Map();
  for (const b of booked) {
    if (!byStudent.has(b.student_email)) byStudent.set(b.student_email, []);
    byStudent.get(b.student_email).push(b);
  }
  let moved = 0;
  for (const list of byStudent.values()) {
    const after = list.map((b, i) => {
      const d = days[Math.min(i, days.length - 1)];
      return { ...b, starts_at: d.start, ends_at: d.end, location_id: k.studio,
        room: k.studio === b.location_id ? b.room : room,
        note: note ? `${/^TEST /.test(b.note || "") ? "TEST " : ""}${note}` : b.note };
    });
    await db(c).batch(after.map((b) => db(c).prepare(
      "UPDATE class_bookings SET starts_at = ?, ends_at = ?, location_id = ?, room = ?, note = ?, decided_by = ?, decided_at = ? WHERE id = ? AND status = 'booked'",
    ).bind(b.starts_at, b.ends_at, b.location_id, b.room, b.note, by, at, b.id)));
    moved += 1;
    if (notify === false) continue;
    const r = after[0];
    const config = c.config || { courses: {} };
    await tell(c.env, { ctx: c.ctx }, {
      kind: "changed", name: r.student_name || "", email: r.student_email,
      course: ((c.catalogue.courses || {})[r.course_id] || {}).name || r.course_id,
      studio: ((c.catalogue.studios || {})[k.studio] || {}).name || studioName(config, k.studio),
      sessions: after.map((x) => ({ start: x.starts_at, end: x.ends_at, room: x.room || "",
        instructor: (x.instructor_id && ((config.instructors || {})[x.instructor_id] || {}).name) || "" })),
      was: { start: list[0].starts_at, end: list[0].ends_at },
      workshop: `${whenText(k)}, ${k.venue ? `pop-up at ${k.venue}, ` : ""}${((c.catalogue.studios || {})[k.studio] || {}).name || ""}`,
      ...(minimum ? { minimum: true } : {}),
      sentAt: at, site: (c.catalogue && c.catalogue.site) || "", seller: (c.catalogue && c.catalogue.seller) || null,
    });
  }
  return moved;
}

/* ------------------------------------------- the 2-student minimum

   Julia, 14 Dec 2026: a prescheduled workshop runs with at least 2 students.
   The apps check every morning (nae-inc worker/minimum.js) and flag one that
   starts in 3 or 4 days with fewer than that to admin@ and sales@, who
   choose: combine it with another workshop of the same course, move it,
   run it anyway, or cancel it. Nothing here happens by itself: a date
   Kalleigh set only changes when a person picks one of these. */

export const MINIMUM = 2;
/* Flagged 4 days out, and again 3 days out if nobody has acted. */
export const FLAG_DAYS = [4, 3];

const dayGap = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 864e5);

async function runAnywayMap(c) {
  const { results } = await db(c).prepare("SELECT * FROM workshop_minimum").all();
  return new Map((results || []).map((r) => [r.id, { at: r.run_anyway_at, by: r.run_anyway_by || null }]));
}

/* Where a workshop stands against the minimum, counting only paid students.
   The apps add students linked on the Calendar before they flag it.
   underMinimum: on the website, starting within the next 4 days (today
   included), short of 2 students, and nobody chose to run it anyway. */
export function minimumOf(k, students, runAnyway, today) {
  const daysOut = dayGap(today, k.date);
  return {
    minimum: MINIMUM, daysOut, runAnyway: runAnyway ? { ...runAnyway } : null,
    underMinimum: onSite(k) && daysOut >= 0 && daysOut <= Math.max(...FLAG_DAYS) && students < MINIMUM && !runAnyway,
  };
}

const staffOnly = (scope) => (scope ? no(403, "Only administrators and staff can change prescheduled workshops") : null);
async function liveOne(c, id) {
  const rows = await readWorkshops(db(c), seedOf(c));
  return rows.find((x) => x.id === text(id, 40) && !x.removed) || null;
}
const whereText = (c, k) => `${whenText(k)}, ${k.venue ? `pop-up at ${k.venue}, ` : ""}${((c.catalogue.studios || {})[k.studio] || {}).name || ""}`;

/* "Run anyway": the check stops flagging it (on = false undoes that). */
export async function setRunAnyway(c, { id, on = true, scope = null, actor = "" } = {}) {
  const refused = staffOnly(scope);
  if (refused) return refused;
  const k = await liveOne(c, id);
  if (!k) return no(404, "That workshop isn't there any more");
  if (on === false) {
    await db(c).prepare("DELETE FROM workshop_minimum WHERE id = ?").bind(k.id).run();
    return { ok: true, id: k.id, runAnyway: null };
  }
  const at = new Date().toISOString(), by = text(actor, 254) || "staff";
  await db(c).prepare(
    `INSERT INTO workshop_minimum (id, run_anyway_at, run_anyway_by) VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET run_anyway_at = excluded.run_anyway_at, run_anyway_by = excluded.run_anyway_by`,
  ).bind(k.id, at, by).run();
  return { ok: true, id: k.id, runAnyway: { at, by } };
}

/* "Combine": everyone booked into workshop id moves into workshop into (the
   same course, another studio or date), is emailed that the two were
   combined, and id is hidden from the website. Its record stays. */
export async function combineWorkshop(c, { id, into, scope = null, actor = "", notify = true } = {}) {
  const refused = staffOnly(scope);
  if (refused) return refused;
  const from = await liveOne(c, id);
  const to = await liveOne(c, into);
  if (!from) return no(404, "That workshop isn't there any more");
  if (!to || to.id === from.id) return no(400, "Choose the workshop to combine it with");
  if (to.courseId !== from.courseId) return no(400, "Only workshops of the same course can be combined");
  if (!isReady(to) || to.hidden) return no(409, "The workshop you combine it with must be on the website, with a studio and times");
  if (dayGap(torontoNow().slice(0, 10), to.date) < 0) return no(409, "That workshop has already started");
  const booked = await bookedIn(c, from.id);
  const at = new Date().toISOString(), by = text(actor, 254) || "staff";
  const moved = await moveStudents(c, booked, to, { by, at, minimum: true, note: notes(to.id)[0], notify });
  await db(c).prepare("UPDATE workshops SET hidden = 1, updated_at = ?, updated_by = ? WHERE id = ?").bind(at, by, from.id).run();
  return { ok: true, moved, hidden: from.id, into: { id: to.id, when: whereText(c, to) }, emailed: notify !== false && moved > 0 };
}

/* "Cancel": every student booked into it is cancelled and emailed that it
   didn't reach 2 students, with a full refund or another date (Julia's
   choice, 14 Dec 2026). The refund itself is made in Stripe by hand; the
   answer lists who to refund. The workshop is hidden, not removed, so its
   record stays. */
export async function cancelWorkshop(c, { id, scope = null, actor = "", notify = true } = {}) {
  const refused = staffOnly(scope);
  if (refused) return refused;
  const k = await liveOne(c, id);
  if (!k) return no(404, "That workshop isn't there any more");
  const booked = await bookedIn(c, k.id);
  const at = new Date().toISOString(), by = text(actor, 254) || "staff";
  if (booked.length) {
    await db(c).batch(booked.map((b) => db(c).prepare(
      `UPDATE class_bookings SET status = 'cancelled', decided_by = ?, decided_at = ?,
         note = trim(coalesce(note,'') || ' [cancelled: under the 2-student minimum]') WHERE id = ? AND status = 'booked'`,
    ).bind(by, at, b.id)));
  }
  await db(c).prepare("UPDATE workshops SET hidden = 1, updated_at = ?, updated_by = ? WHERE id = ?").bind(at, by, k.id).run();
  const byStudent = new Map();
  for (const b of booked) {
    if (!byStudent.has(b.student_email)) byStudent.set(b.student_email, []);
    byStudent.get(b.student_email).push(b);
  }
  if (notify !== false) {
    const config = c.config || { courses: {} };
    for (const list of byStudent.values()) {
      const r = list[0];
      await tell(c.env, { ctx: c.ctx }, {
        kind: "cancelled", name: r.student_name || "", email: r.student_email, minimum: true,
        course: ((c.catalogue.courses || {})[r.course_id] || {}).name || r.course_id,
        studio: ((c.catalogue.studios || {})[k.studio] || {}).name || studioName(config, k.studio),
        sessions: list.map((x) => ({ start: x.starts_at, end: x.ends_at, room: x.room || "", instructor: "" })),
        workshop: whereText(c, k),
        sentAt: at, site: (c.catalogue && c.catalogue.site) || "", seller: (c.catalogue && c.catalogue.seller) || null,
      });
    }
  }
  return { ok: true, cancelled: byStudent.size, hidden: k.id, emailed: notify !== false && byStudent.size > 0,
    refund: [...byStudent.values()].map((l) => ({ name: l[0].student_name || "", email: l[0].student_email })) };
}
