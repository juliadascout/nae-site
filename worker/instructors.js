import { whoIs } from "./welcome.js";
import { noteLead } from "./leads.js";
/* Applications to teach with NAE, from /careers/apply/ (straight from the
   site) and /careers/apply/indeed/ (somebody who applied on Indeed, whose
   resume NAE already has).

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

   Sorting (Jules, 16 Dec 2026): an applicant who can teach two courses in two
   subjects gets the booking link and is listed in the apps' Contacts as an
   applicant (qualified = 1). One who is not, and ticked the course-news box,
   becomes a lead with express consent. Without the box nobody goes on the
   Leads board or a mailing list: applying for work is not asking to buy a
   course (PIPEDA purpose, CASL consent). An application is deleted after a
   year; the network address after a day.

   The questions leave out, on purpose (Ontario Human Rights Code; the OHRC's
   guide on application forms): age, origin, citizenship or work permits,
   languages, health, family, and the name of the school they trained at.
   Every question asked is required.

   Robots: as for questions, a hidden field filled in, or a form sent within
   seconds of the page opening, is thanked and dropped. */

export const TEACH_PATH = "/api/instructor-application";
/* GET: has the signed-in website account applied to teach? For the account
   page, which then shows the application instead of the student dashboard. */
export const APPLIED_PATH = "/api/account/application";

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
export const PROVINCES = ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"];
export const SOURCES = ["site", "indeed"];
/* The pop-up role is taught in the applicant's own salon (careers.json
   salonRoles); build/build.py keeps the same lists. */
export const SALON_SPACE = ["A commercial suite", "A home-based salon with a separate business entrance", "Neither yet"];
export const SALON_PHU = ["Yes", "In progress", "No"];
export const SALON_INSURANCE = ["Yes", "Not yet, but I would get it", "No"];

/* The booking link (Jules, 16 Dec 2026): only for an application that can
   teach at least two courses, now or with prep, in at least two different
   subjects. careers.subjects maps course id -> subject (build.py). The link
   is never in the page; the Worker hands it over only when this holds. */
export function bookingFor(teach, careers) {
  const booking = careers && careers.booking;
  if (!booking) return null;
  const subjects = (careers && careers.subjects) || {};
  const can = Object.keys(teach || {}).filter((k) => teach[k] === "now" || teach[k] === "prep");
  const kinds = new Set(can.map((k) => subjects[k]).filter(Boolean));
  return can.length >= 2 && kinds.size >= 2 ? booking : null;
}
const POSTAL = /^([A-Za-z]\d[A-Za-z])[ -]?(\d[A-Za-z]\d)$/;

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
export async function handleTeach(request, env, ctx, catalogue, careers) {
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
  const roles = (careers && careers.roles) || {};
  const postal = POSTAL.exec(line(b.postal, 10));
  const f = {
    source: pick(b.source, SOURCES) || "site",
    role: b.role === "general" ? "general" : (typeof b.role === "string" && Object.hasOwn(roles, b.role) ? b.role : ""),
    street: line(b.street, 160),
    city: line(b.city, 80),
    province: pick(b.province, PROVINCES),
    postal: postal ? `${postal[1]} ${postal[2]}`.toUpperCase() : "",
    resumeByEmail: b.resumeByEmail === true,
    /* CASL express consent: an unticked box they ticked. Course news only. */
    marketing: b.marketing === true,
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
  const salonRole = ((careers && careers.salonRoles) || []).includes(f.role);
  const salon = salonRole ? {
    city: line(b.salonCity, 80), rate: line(b.rate, 40), maps: line(b.maps, 300), social: line(b.social, 120),
    space: pick(b.space, SALON_SPACE), phu: pick(b.phu, SALON_PHU), insurance: pick(b.insurance, SALON_INSURANCE),
    stations: yesNo(b.stations), facilities: yesNo(b.facilities),
  } : null;
  if (salon) f.studios = [];

  if (!f.role) return refuse(400, "Please choose the role you are applying for.", "role");
  if (!f.name) return refuse(400, "Please tell us your full name.", "name");
  if (!ADDRESS.test(f.email)) return refuse(400, "Please check your email address: we contact you there.", "email");
  if (!PHONE.test(f.phone)) return refuse(400, "Please check your phone number.", "phone");
  if (!f.street) return refuse(400, "Please enter your street address.", "street");
  if (!f.city) return refuse(400, "Please enter your city.", "city");
  if (!f.province) return refuse(400, "Please choose your province.", "province");
  if (!f.postal) return refuse(400, "Please check your postal code, for example A1A 1A1.", "postal");
  if (!f.diploma) return refuse(400, "Please say whether you have a college diploma in esthetics or cosmetology.", "diploma");
  if (!f.trained) return refuse(400, "Please tell us what you completed, and when.", "trained");
  if (!f.years) return refuse(400, "Please choose how long you have worked in beauty.", "years");
  if (!f.clients) return refuse(400, "Please say whether you have worked on at least 30 clients.", "clients");
  if (!f.taught) return refuse(400, "Please say whether you have taught before.", "taught");
  if (f.taught !== TAUGHT[0] && !f.taughtWhere) return refuse(400, "Please tell us where you have taught, and for how long.", "taughtWhere");
  if (!Object.keys(teach).length) return refuse(400, "Please mark at least one course you can teach, or would like to.", "courses");
  if (salon) {
    if (!salon.city) return refuse(400, "Please tell us which city or town your salon is in.", "salonCity");
    if (!salon.rate) return refuse(400, "Please tell us your desired rate of pay per hour.", "rate");
    if (!salon.maps) return refuse(400, "Please add your salon's Google Maps link.", "maps");
    if (!salon.social) return refuse(400, "Please add your salon's social handle, or write none.", "social");
    if (!salon.space) return refuse(400, "Please say what kind of space your salon is.", "space");
    if (!salon.phu) return refuse(400, "Please answer the question about Public Health registration.", "phu");
    if (!salon.insurance) return refuse(400, "Please answer the question about insurance.", "insurance");
    if (!salon.stations) return refuse(400, "Please say whether you have at least 2 beds or stations.", "stations");
    if (!salon.facilities) return refuse(400, "Please answer the question about the washroom and parking.", "facilities");
  } else if (!f.studios.length) return refuse(400, "Please choose at least one studio you could teach at.", "studios");
  if (!f.hours) return refuse(400, "Please choose how many hours a week you could teach.", "hours");
  if (!f.unavailable) return refuse(400, "Please tell us the days or times you can't teach, or write none.", "unavailable");
  if (!f.blocks) return refuse(400, "Please say whether full-day blocks work for you.", "blocks");
  if (!f.notice) return refuse(400, "Please choose how much notice you need for class dates.", "notice");
  if (!f.contractor) return refuse(400, "Please answer the question about contract work.", "contractor");
  if (!f.format) return refuse(400, "Please answer the question about how teaching works.", "format");
  if (!f.noncompete) return refuse(400, "Please answer the question about your current employer.", "noncompete");
  /* Somebody applying from the site has no resume with us yet: a link, or
     their word that they will reply to the receipt with it attached. Indeed
     already sent it. */
  if (f.source === "site" && !f.link && !f.resumeByEmail) {
    return refuse(400, "Please add a link to your resume, or tick the box to send it by email.", "link");
  }
  if (f.source === "indeed") { f.link = ""; f.resumeByEmail = false; }

  const ip = request.headers.get("CF-Connecting-IP") || null;
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  const booking = bookingFor(teach, careers);
  try {
    if (ip) {
      const n = await db.prepare(
        "SELECT COUNT(*) AS n FROM instructor_applications WHERE ip = ? AND created_at > ?",
      ).bind(ip, ago(3600e3)).first();
      if ((n?.n || 0) >= PER_HOUR) return refuse(429, "Too many applications from here in the last hour. Please try again later.");
    }
    /* Qualified for a call: the booking link goes back, and the apps list
       them as an applicant (Contacts). */
    await db.prepare(
      `INSERT INTO instructor_applications (id, created_at, source, role, name, email, phone, street, city, province,
         postal, diploma, trained, years, clients, taught, taught_where, courses, studios, hours, unavailable,
         blocks, notice, contractor, format, noncompete, link, resume_by_email, ip, stage, stage_since,
         qualified, marketing, salon)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?)`,
    ).bind(id, now, f.source, f.role, f.name, f.email, f.phone, f.street, f.city, f.province, f.postal,
           f.diploma, f.trained, f.years, f.clients,
           f.taught, f.taughtWhere || null, JSON.stringify(teach), JSON.stringify(f.studios), f.hours,
           f.unavailable, f.blocks, f.notice, f.contractor, f.format, f.noncompete, f.link || null,
           f.resumeByEmail ? 1 : 0, ip, now, booking ? 1 : 0, f.marketing ? 1 : 0,
           salon ? JSON.stringify(salon) : null).run();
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
    /* Not qualified for a call, but asked for course news: a lead, with
       express consent, for Kalleigh's follow-ups. A job application alone is
       not a sales enquiry, so without the box nobody becomes a lead. */
    if (!booking && f.marketing) {
      const lead = await noteLead(env, {
        email: f.email, name: f.name, phone: f.phone, source: "instructor-application", stage: "new",
        event: { kind: "applied-to-teach", detail: "Applied to teach and asked for course news" },
      });
      if (lead) {
        try {
          await db.prepare("UPDATE instructor_applications SET lead_id = ? WHERE id = ?").bind(lead.id, id).run();
          await db.prepare(
            `INSERT INTO consents (id, lead_id, email, kind, given_at, expires_at, source)
             VALUES (?, ?, ?, 'express', ?, NULL, 'instructor-application')`,
          ).bind(crypto.randomUUID(), lead.id, f.email, now).run();
        } catch (e) { console.error("instructor application: lead link or consent not saved:", e.message); }
      }
    }
    if (!env.NOTIFY || typeof env.NOTIFY.instructor !== "function") {
      console.error("instructor application saved, but nobody was emailed: no NOTIFY.instructor");
      return;
    }
    try {
      const r = await env.NOTIFY.instructor({
        source: f.source, role: f.role === "general" ? "Any instructor role" : line(roles[f.role], 140),
        name: f.name, email: f.email, phone: f.phone,
        address: `${f.street}, ${f.city} ${f.province} ${f.postal}`, resumeByEmail: f.resumeByEmail,
        diploma: f.diploma, trained: f.trained, years: f.years, clients: f.clients,
        taught: f.taught, taughtWhere: f.taughtWhere,
        /* Course names grouped by answer, in the catalogue's order. */
        now: Object.keys(teach).filter((k) => teach[k] === "now").map(name),
        prep: Object.keys(teach).filter((k) => teach[k] === "prep").map(name),
        learn: Object.keys(teach).filter((k) => teach[k] === "learn").map(name),
        studios: f.studios.map((s) => line(studios[s].name, 80)), salon,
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
  return json(booking ? { ok: true, booking } : { ok: true });
}

/* The account page asking whether this account applied to teach. Only for a
   confirmed address (a Google sign-in always is), so nobody can sign up with
   somebody else's email and see that they applied. Answers the date, the
   role and the booking link if the application earned it - never the answers. */
export async function handleApplied(request, env, careers) {
  if (request.method !== "GET") return json({ error: "Method not allowed" }, 405);
  const who = await whoIs(request, env);
  if (!who || !who.email) return json({ error: "Sign in first" }, 401);
  const db = env.ENROLMENTS;
  if (!db || !who.emailVerified || who.role !== "member") return json({ applied: false });
  let row = null;
  try {
    row = await db.prepare(
      "SELECT created_at, role, courses FROM instructor_applications WHERE email = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
    ).bind(String(who.email).toLowerCase()).first();
  } catch (e) {
    return json({ applied: false });
  }
  if (!row) return json({ applied: false });
  const roles = (careers && careers.roles) || {};
  return json({
    applied: true, at: row.created_at,
    role: roles[row.role] || null,
    booking: bookingFor((() => { try { return JSON.parse(row.courses || "{}"); } catch (e) { return {}; } })(), careers),
  });
}
