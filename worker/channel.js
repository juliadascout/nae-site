/* Where a lead or a sale came from: the marketing channel.

   Until Dec 2026 a lead's "source" said which form they used (enquiry,
   checkout, scholarship) and nothing said what brought them to the site, so
   nobody could tell whether the ads paid for themselves. The page now keeps
   where each visitor arrived from (assets/src.js) and sends it with every
   form and checkout. This turns that into one of a short list of channels,
   the same list the weekly ROI sheet counts by (roi.js).

   What arrives is the visitor's word, so it is cleaned and cut to size, and
   it only ever labels a record: it never prices, grants or unlocks anything.

   The touch the page sends: { s: utm_source, m: utm_medium, c: utm_campaign,
   r: referring host, fb: 1 (fbclid), g: 1 (gclid), l: landing path, at: day }.
   It sends two: f, the first touch, and last, the latest one that came from
   somewhere. The channel is read from the latest, the usual "last non-direct
   click": the ad that brought somebody back to pay gets the sale. */

export const CHANNELS = {
  meta_ads: "Meta ads",
  google_ads: "Google Ads",
  social: "Social media (unpaid)",
  search: "Search (Google, Bing)",
  email: "Email",
  referral: "Word of mouth / referral",
  jobs: "Indeed / job sites",
  naeinc: "naeinc.ca (old site)",
  other: "Other website",
  unknown: "Direct / unknown",
};

/* The optional question on Stripe's payment page and the Contact form.
   Stripe takes letters and numbers only as an option's value. */
export const HEARD = [
  ["instagram", "Instagram", "social"],
  ["facebook", "Facebook", "social"],
  ["tiktok", "TikTok", "social"],
  ["google", "Google search", "search"],
  ["friend", "A friend or family member", "referral"],
  ["salon", "An instructor or salon", "referral"],
  ["indeed", "Indeed or a job site", "jobs"],
  ["email", "An email from NAE Inc.", "email"],
  ["other", "Somewhere else", "unknown"],
];
const HEARD_CHANNEL = Object.fromEntries(HEARD.map(([v, , ch]) => [v, ch]));

const word = (v, max = 60) => (typeof v === "string" ? v.replace(/[^\w.\-+ /:]/g, "").trim().slice(0, max) : "");

function cleanTouch(t) {
  if (!t || typeof t !== "object") return null;
  const out = {};
  for (const k of ["s", "m", "c", "r"]) { const v = word(t[k]).toLowerCase(); if (v) out[k] = v; }
  const l = word(t.l, 80); if (l) out.l = l;
  const at = word(t.at, 10); if (/^\d{4}-\d{2}-\d{2}$/.test(at)) out.at = at;
  if (t.fb) out.fb = 1;
  if (t.g) out.g = 1;
  return Object.keys(out).some((k) => k !== "l" && k !== "at") ? out : null;
}

/* The page's { f, last }, cleaned. null when there is nothing to keep. */
export function cleanSource(src) {
  if (!src || typeof src !== "object") return null;
  const f = cleanTouch(src.f), last = cleanTouch(src.last);
  if (!f && !last) return null;
  return { ...(f ? { f } : {}), ...(last ? { last } : {}) };
}

/* Small enough for a Stripe metadata value (500 characters). */
export function packSource(src) {
  const c = cleanSource(src);
  if (!c) return "";
  let s = JSON.stringify(c);
  if (s.length > 500) s = JSON.stringify({ last: c.last || c.f });
  return s.length > 500 ? "" : s;
}

export function unpackSource(s) {
  try { return cleanSource(JSON.parse(s)); } catch (e) { return null; }
}

/* "How did you hear about us?": a Stripe option value, or the scholarship
   form's own words. */
export function heardChannel(heard) {
  const h = String(heard || "").toLowerCase().trim();
  if (!h) return null;
  if (HEARD_CHANNEL[h]) return HEARD_CHANNEL[h];
  if (/insta|facebook|\bfb\b|\big\b|tiktok|social|youtube|pinterest/.test(h)) return "social";
  if (/google|search|bing/.test(h)) return "search";
  if (/friend|family|word of mouth|referr|instructor|salon|teacher|student|cousin|sister|mom|coworker/.test(h)) return "referral";
  if (/indeed|job ?bank|job site|linkedin|glassdoor/.test(h)) return "jobs";
  if (/email|newsletter|mailchimp/.test(h)) return "email";
  return null;
}

const PAID = /^(cpc|ppc|paid|paid[_ -]?social|paidsocial|ads?|display|banner|sponsored|boost(ed)?)$/;
const META = /(^|[^a-z])(fb|ig|facebook|instagram|meta|an|messenger)([^a-z]|$)/;
const SEARCH_HOST = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|yahoo\.com|ecosia\.org|search\.brave\.com)$/;
const SOCIAL_HOST = /(^|\.)(facebook\.com|fb\.com|instagram\.com|tiktok\.com|pinterest\.[a-z.]+|youtube\.com|x\.com|t\.co|threads\.net|linkedin\.com|reddit\.com)$/;
const MAIL_HOST = /(^|\.)(mail\.google\.com|outlook\.live\.com|outlook\.office\.com|mail\.yahoo\.com|mailchi\.mp|list-manage\.com)$/;
const JOB_HOST = /(^|\.)(indeed\.com|indeed\.ca|jobbank\.gc\.ca|glassdoor\.[a-z.]+)$/;

/* One touch -> a channel key. */
export function touchChannel(t) {
  if (!t) return "unknown";
  const s = t.s || "", m = t.m || "", r = t.r || "";
  if (t.g || (PAID.test(m) && /google|youtube|gdn/.test(s))) return "google_ads";
  if (PAID.test(m)) return META.test(s) || t.fb ? "meta_ads" : "other";
  if (m === "email" || /mailchimp|newsletter/.test(s)) return "email";
  if (/indeed|jobbank|glassdoor/.test(s) || JOB_HOST.test(r)) return "jobs";
  /* Facebook adds fbclid to every link clicked on it, ads and posts alike;
     without utm_medium=paid it cannot be told from a post, so it is counted
     as social. Isha's ad links carry utm_medium=paid (see the ROI sheet's
     notes), which is what makes an ad an ad here. */
  if (META.test(s) || /tiktok|pinterest|youtube|linkedin/.test(s) || SOCIAL_HOST.test(r) || t.fb) return "social";
  if (MAIL_HOST.test(r)) return "email";       // before search: mail.google.com
  if (/google|bing/.test(s) || SEARCH_HOST.test(r)) return "search";
  if (/(^|\.)naeinc\.ca$/.test(r) || s === "naeinc") return "naeinc";
  if (s || r) return "other";
  return "unknown";
}

/* The record's channel: from the latest touch; when that says nothing (a
   typed address, a bookmark, an app that hides where it came from) the
   person's own answer to "How did you hear about us?" decides. */
export function channelOf(src, heard) {
  const c = cleanSource(src);
  const ch = touchChannel(c && (c.last || c.f));
  if (ch !== "unknown") return ch;
  return heardChannel(heard) || "unknown";
}
