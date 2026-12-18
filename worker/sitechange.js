import { whoIs } from "./welcome.js";

/* Site change requests (Kalleigh, 18 Dec 2026; Jules: "Set it all up").

   Staff ask for a change to the website from their account page: which page,
   what to change, and if they like a photo. Nothing is kept here. The apps'
   Worker emails the request to one inbox (admin@beautycourse.ca) with a
   subject that starts "site change", so every request can be found with one
   search, and replying answers whoever asked (NOTIFY.siteChange, nae-inc
   worker/notify.js).

   Only a signed-in account with a staff or administrator role can send one,
   and only about a page this site actually publishes. */

export const SITE_CHANGE_PATH = "/api/site-change";

const ROLES = new Set(["admin", "staff"]);
const MAX_BODY = 8 * 1024 * 1024;           // a photo of about 5 MB, base64, and the words
const PHOTO_MAX_B64 = 7 * 1024 * 1024;
const PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);
const PAGE = /^\/[A-Za-z0-9\-._~\/%]{0,299}$/;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const refuse = (status, error) => json({ error }, status);
const line = (v, max) => (typeof v === "string"
  ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
const block = (v, max) => (typeof v === "string"
  ? v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max) : "");

/* The page has to be one this site serves: the static files answer for it. */
async function published(env, page) {
  if (!env.ASSETS) return true;
  try {
    const r = await env.ASSETS.fetch(new Request("https://assets.internal" + page, { method: "HEAD" }));
    return r.status === 200 || r.status === 304;
  } catch (e) {
    return false;
  }
}

export async function handleSiteChange(request, env, ctx) {
  const who = await whoIs(request, env);
  if (!who) return refuse(401, "Please sign in first.");
  if (!ROLES.has(who.role)) return refuse(403, "Site change requests are for NAE Inc. staff.");

  let body;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY) return refuse(413, "That photo is too large. Please send one under 5 MB.");
    body = JSON.parse(raw);
  } catch (e) {
    return refuse(400, "That request could not be read. Please try again.");
  }

  let page = line(body && body.page, 300);
  try { page = new URL(page, "https://beautycourse.ca").pathname; } catch (e) { page = ""; }
  if (!PAGE.test(page)) return refuse(400, "Please choose the page to change.");
  if (!page.endsWith("/") && !/\.[a-z]{2,5}$/i.test(page)) page += "/";
  const change = block(body && body.change, 4000);
  if (change.length < 3) return refuse(400, "Please describe the change.");
  if (!(await published(env, page))) return refuse(400, "That page isn't on the site. Please choose it from the list.");

  let photo = null;
  if (body && body.photo) {
    const p = body.photo;
    const type = line(p.type, 40).toLowerCase();
    const data = typeof p.data === "string" ? p.data.replace(/\s+/g, "") : "";
    if (!PHOTO_TYPES.has(type)) return refuse(400, "The photo has to be a JPEG, PNG, WebP or HEIC picture.");
    if (!data || data.length > PHOTO_MAX_B64 || !/^[A-Za-z0-9+/]+=*$/.test(data)) {
      return refuse(400, "That photo could not be read, or is over 5 MB.");
    }
    photo = { filename: line(p.filename, 80) || "photo", type, data };
  }

  if (!env.NOTIFY || typeof env.NOTIFY.siteChange !== "function") {
    console.error("site change not sent: no NOTIFY.siteChange");
    return refuse(503, "Site change requests can't be sent just now. Please email admin@beautycourse.ca instead.");
  }
  let r = null;
  try {
    r = await env.NOTIFY.siteChange({
      page, title: line(body.title, 120), change, name: line(who.name, 120), email: who.email,
      site: new URL(request.url).origin, ...(photo ? { photo } : {}),
    });
  } catch (e) {
    console.error("site change not sent:", e && e.message);
  }
  if (!r || !r.sent) {
    if (r && r.reason === "too many") return refuse(429, "That's a lot of requests in an hour. Please wait a little, or email admin@beautycourse.ca.");
    console.error("site change not sent:", JSON.stringify(r));
    return refuse(502, "Your request didn't go through. Please try again, or email admin@beautycourse.ca.");
  }
  return json({ ok: true });
}
