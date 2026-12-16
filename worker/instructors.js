/* Applications to teach with NAE, from the page at /teach-with-us/.

   The page replaces the routine half of the first-stage video call: the same
   questions were asked of every candidate in the Fall 2026 round (credential,
   experience, where and when they can teach, the contractor arrangement) and
   the course list read out one by one. Asking them here leaves the call for
   what only a call can show.

   Kept here, beside the questions and scholarship applications, and not in
   any repository: an application is personal data. Every administrator is
   emailed the whole application by the apps' Worker (NOTIFY, nae-inc
   worker/notify.js), the applicant gets a receipt, and staff can download
   every application as a spreadsheet from Leads (nae-inc
   /api/leads/instructors.csv).

   Not a lead. Somebody applying for work is not somebody buying a course, so
   nothing here goes on the Leads board or any mailing list (PIPEDA: used only
   for the purpose it was given for). An application is deleted after a year;
   the network address after a day.

   The questions leave out, on purpose: age, origin, languages, health,
   family, work permits and where the person lives. Hiring is screened on the
   work, not on those, so the form does not collect them.

   Robots: as for questions, a hidden field filled in, or a form sent within
   seconds of the page opening, is thanked and dropped. */

export const TEACH_PATH = "/api/instructor-application";

/* What each course answer means. "no" is the default on the page. */
export const LEVELS = {
  now: "Can teach now",
  prep: "Can teach with prep time",
  learn: "Would like to learn it",
  no: "No",
};
export const YEARS = ["Under 2 years", "2 to 5 years", "5 to 10 years", "Over 10 years"];
export const TAUGHT = ["No, not yet", "Yes, one-on-one or in a salon", "Yes, at a school or college"];
export const HOURS = ["Under 5 hours", "5 to 10 hours", "10 to 20 hours", "Over 20 hours"];
export const NOTICE = ["A few days", "About a week", "Two weeks or more"];
export const NONCOMPETE = ["No", "Yes", "Not sure"];

const PER_HOUR = 3;        // applications from one network address
const IP_HOURS = 24;       // then the address is cleared from the row
const KEEP_DAYS = 365;     // then the application is deleted
const MIN_MS = 8000;       // nobody reads this form and fills it in faster
const MAX_BODY = 20000;    // bytes: the longest honest answer is well under this

const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const PHONE = /^[0-9+().\s-]{7,30}(?:\s*(?:x|ext\.?)\s*\d{1,6})?$/i;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const refuse = (status, error, field) => json(field ? { error, field } : { error }, status);

const line = (v, max) => (typeof v === "string"
  ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max)
  : "");
const pick = (v, list) => (list.includes(v) ? v : "");
const yesNo = (v) => (v === "yes" || v === "no" ? v : "");
const ago = (ms) => new Date(Date.now() - ms).toISOString();

/* `catalogue` is the build's prices.json: an application can only name
   courses and studios that exist, and the emails give their names. */
export async function handleTeach(request, env, ctx, catalogue) {
  const db = env.ENROLMENTS;
  if (!db) return refuse(503, "Applications cannot be sent just now. Please email us instead.");

  let b;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY) return refuse(413, "That is too long to send. Please shorten your answers.");
    b = JSON.parse(raw);
  } catch (e) {
    return refuse(400, "Expected JSON");
  }
  if (!b || typeof b !== "object" || Array.isArray(b)) return refuse(400, "Expected JSON");
  if (b.website || !(Number(b.elapsed) >= MIN_MS)) return json({ ok: true });

  const courses = (catalogue && catalogue.courses) || {};
  const studios = (catalogue && catalogue.studios) || {};
  /* Course answers by id; anything not "no" is kept. An id that is not a
     course, or an answer that is not one of the four, is ignored. */
  const given = b.courses && typeof b.courses === "object" && !Array.isArray(b.courses) ? b.courses : {};
  const teach = {};
  for (const id of Object.keys(courses)) {
    const v = given[id];
    if (typeof v === "string" && Object.hasOwn(LEVELS, v) && v !== "no") teach[id] = v;
  }
  const f = {
    name: line(b.name, 120),
    email: line(b.email, 254).toLowerCase(),
    phone: line(b.phone, 40),
    diploma: yesNo(b.diploma),
    trained: line(b.trained, 300),
    years: pick(b.years, YEARS),
    clients: yesNo(b.clients),
    taught: pick(b.taught, TAUGHT),
    taughtWhere: line(b.taughtWhere, 300),
    studios: (Array.isArray(b.studios) ? b.studios : []).slice(0, 10)
      .filter((id, i, a) => typeof id === "string" && Object.hasOwn(studios, id) && a.indexOf(id) === i),
    hours: pick(b.hours, HOURS),
    unavailable: line(b.unavailable, 300),
    blocks: yesNo(b.blocks),
    notice: pick(b.notice, NOTICE),
    contractor: yesNo(b.contractor),
    format: yesNo(b.format),
    noncompete: pick(b.noncompete, NONCOMPETE),
    link: line(b.link, 300),
  };

  if (!f.name) return refuse(400, "Please tell us your full name.", "name");
  if (!ADDRESS.test(f.email)) return refuse(400, "Please check your email address: we contact you there.", "email");
  if (!PHONE.test(f.phone)) return refuse(400, "Please check your phone number.", "phone");
  if (!f.diploma) return refuse(400, "Please say whether you have a college diploma in esthetics or cosmetology.", "diploma");
  if (!f.trained) return refuse(400, "Please tell us where you trained and what you finished with.", "trained");
  if (!f.years) return refuse(400, "Please choose how long you have worked in beauty.", "years");
  if (!f.clients) return refuse(400, "Please say whether you have worked on at least 30 clients.", "clients");
  if (!f.taught) return refuse(400, "Please say whether you have taught before.", "taught");
  if (!Object.keys(teach).length) return refuse(400, "Please mark at least one course you can teach, or would like to.", "courses");
  if (!f.studios.length) return refuse(400, "Please choose at least one studio you could teach at.", "studios");
  if (!f.hours) return refuse(400, "Please choose how many hours a week you could teach.", "hours");
  if (!f.blocks) return refuse(400, "Please say whether full-day blocks work for you.", "blocks");
  if (!f.notice) return refuse(400, "Please choose how much notice you need for class dates.", "notice");
  if (!f.contractor) return refuse(400, "Please answer the question about contract work.", "contractor");
  if (!f.format) return refuse(400, "Please answer the question about how teaching works.", "format");
  if (!f.noncompete) return refuse(400, "Please answer the question about your current employer.", "noncompete");

  const ip = request.headers.get("CF-Connecting-IP") || null;
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  try {
    if (ip) {
      const n = await db.prepare(
        "SELECT COUNT(*) AS n FROM instructor_applications WHERE ip = ? AND created_at > ?",
      ).bind(ip, ago(3600e3)).first();
      if ((n?.n || 0) >= PER_HOUR) return refuse(429, "Too many applications from here in the last hour. Please try again later.");
    }
    await db.prepare(
      `INSERT INTO instructor_applications (id, created_at, name, email, phone, diploma, trained, years, clients,
         taught, taught_where, courses, studios, hours, unavailable, blocks, notice, contractor, format,
         noncompete, link, ip, stage, stage_since)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)`,
    ).bind(id, now, f.name, f.email, f.phone, f.diploma, f.trained, f.years, f.clients,
           f.taught, f.taughtWhere || null, JSON.stringify(teach), JSON.stringify(f.studios), f.hours,
           f.unavailable || null, f.blocks, f.notice, f.contractor, f.format, f.noncompete, f.link || null,
           ip, now).run();
    /* The purge, on the way out: no application older than a year, and no
       network address older than a day. */
    await db.prepare("DELETE FROM instructor_applications WHERE created_at < ?").bind(ago(KEEP_DAYS * 86400e3)).run();
    await db.prepare("UPDATE instructor_applications SET ip = NULL WHERE ip IS NOT NULL AND created_at < ?")
      .bind(ago(IP_HOURS * 3600e3)).run();
  } catch (e) {
    console.error("instructor application not saved:", e.message);
    return refuse(503, "Your application could not be sent just now. Please try again in a few minutes, or email us.");
  }

  /* Saved; now the emails. The applicant does not wait for them, and nothing
     in them can make the application fail. */
  const name = (cid) => line(courses[cid].name, 140);
  const telling = (async () => {
    if (!env.NOTIFY || typeof env.NOTIFY.instructor !== "function") {
      console.error("instructor application saved, but nobody was emailed: no NOTIFY.instructor");
      return;
    }
    try {
      const r = await env.NOTIFY.instructor({
        name: f.name, email: f.email, phone: f.phone,
        diploma: f.diploma, trained: f.trained, years: f.years, clients: f.clients,
        taught: f.taught, taughtWhere: f.taughtWhere,
        /* Course names grouped by answer, in the catalogue's order. */
        now: Object.keys(teach).filter((k) => teach[k] === "now").map(name),
        prep: Object.keys(teach).filter((k) => teach[k] === "prep").map(name),
        learn: Object.keys(teach).filter((k) => teach[k] === "learn").map(name),
        studios: f.studios.map((s) => line(studios[s].name, 80)),
        hours: f.hours, unavailable: f.unavailable, blocks: f.blocks, notice: f.notice,
        contractor: f.contractor, format: f.format, noncompete: f.noncompete, link: f.link,
        sentAt: now,
        site: (catalogue && catalogue.site) || "", seller: (catalogue && catalogue.seller) || null,
      });
      if (!r || !r.admins) console.error("instructor application saved, but no administrator was emailed:", JSON.stringify(r));
    } catch (e) {
      console.error("instructor application saved, but nobody was emailed:", e.message);
    }
  })();
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(telling);
  else await telling;
  return json({ ok: true });
}
