import { recordEnrolment, setStage, enrolmentNotice, tellEnrolment } from "./enrolments.js";
import { noteLead } from "./leads.js";
import { HEARD, packSource, unpackSource, channelOf } from "./channel.js";
import { offerQuote, findOffer, whenText, offerPath, workshopDays } from "./blackfriday.js";
import { recordWorkshop } from "./booking.js";

/* Stripe Checkout: how the site takes payment (29 Oct 2026, replacing PayPal).

   The shape is what makes it safe. The Worker creates the Checkout Session
   from its own price list, so the amount is decided where a buyer cannot
   reach it; the buyer pays on Stripe's page; and a sale is recorded and
   confirmed ONLY when Stripe's signed webhook says the session is paid. The
   browser coming back to the site proves nothing and records nothing - under
   PayPal it did, and a $1 order made with the public client id was recorded
   and confirmed as a $1,400 enrolment.

   Configuration (wrangler.toml and Worker secrets):
     STRIPE_SECRET_KEY      secret  sk_test_... / sk_live_... (or a restricted rk_ key)
     STRIPE_WEBHOOK_SECRET  secret  whsec_... from the webhook endpoint
     STRIPE_HST_RATE        var     optional. Left empty, the Worker finds or
                                    creates the "HST 13%" tax rate in Stripe
                                    itself (hstRate below), so nobody has to
                                    make one in the Dashboard. Stripe Tax is NOT
                                    used - it costs a fee on every sale for a
                                    rate that is always 13% here.
   Test and live each have their own three values; the key's prefix decides
   which mode the site says it is in. */

const API = "https://api.stripe.com/v1";

/* Signatures older than this are refused, so a captured delivery cannot be
   replayed later. Five minutes is the tolerance Stripe's own libraries use. */
const TOLERANCE_SECONDS = 300;

export function stripeMode(env) {
  const key = env.STRIPE_SECRET_KEY || "";
  return /^(sk|rk)_live_/.test(key) ? "live" : "test";
}

/* A key that is not a Stripe secret key is never sent anywhere. One GitHub
   token was already pasted into the PayPal secret by mistake. */
function keyProblem(env) {
  const key = env.STRIPE_SECRET_KEY || "";
  if (!key) return "STRIPE_SECRET_KEY is not set";
  if (/^pk_/.test(key)) return "STRIPE_SECRET_KEY holds the publishable key (pk_), not the secret key";
  if (!/^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.test(key)) return "STRIPE_SECRET_KEY does not look like a Stripe secret key - it was not sent";
  return null;
}

export function checkoutReady(env) {
  return env.CHECKOUT_ENABLED === "true" && !keyProblem(env) && !!env.STRIPE_WEBHOOK_SECRET;
}

/* Can the Stripe account take a charge right now?

   Configured is not the same as able to charge. From 29 Oct to 1 Dec 2026
   Stripe held the account for a business document and a photo ID: incoming
   charges were paused the whole time, and from about 27 Nov Stripe refused to
   make new checkout sessions at all. Every Pay press in those days ended on
   "Could not start the payment" (the 8 checkout_error events in GA4, 29 Nov to
   1 Dec), and nothing on the site said why. This asks Stripe, so a hold like
   that shuts the Pay button and leaves Book a call, instead of a button that
   fails, and /api/checkout/health names the hold.

   Advisory, so it never stands in the way of a working checkout:
   - remembered for ten minutes per isolate, so a page view is not a Stripe call;
   - one read at a time: requests that arrive while a read is out share it;
   - three seconds at most; a read that is slow or fails is "unknown" (null),
     and unknown leaves checkout as the configuration says;
   - a failed read never replaces an answer that is still fresh, and an older
     read that finishes late never replaces a newer one. */
const ACCOUNT_TTL_MS = 10 * 60 * 1000;
const ACCOUNT_UNKNOWN_TTL_MS = 60 * 1000;
const ACCOUNT_TIMEOUT_MS = 3000;
const emptyCache = () => ({ key: null, at: 0, ttl: 0, value: null, seq: 0 });
let accountCache = emptyCache();
let accountInflight = { key: null, promise: null };
let accountSeq = 0;

/* For the tests: start from nothing. */
export function forgetAccountStatus() {
  accountCache = emptyCache();
  accountInflight = { key: null, promise: null };
}

async function readAccount(env) {
  try {
    const a = await stripe(env, "GET", "/account", undefined, { timeoutMs: ACCOUNT_TIMEOUT_MS });
    const req = (a && a.requirements) || {};
    return {
      chargesEnabled: a.charges_enabled !== false,
      payoutsEnabled: a.payouts_enabled !== false,
      disabledReason: req.disabled_reason || null,
      pastDue: Array.isArray(req.past_due) ? req.past_due.length : 0,
    };
  } catch (e) {
    return null;
  }
}

/* fresh: read now even if a remembered answer is fresh (the health page). */
export async function accountStatus(env, { fresh = false, now = () => Date.now() } = {}) {
  if (keyProblem(env)) return null;
  const key = env.STRIPE_SECRET_KEY;
  const live = () => accountCache.key === key && now() - accountCache.at < accountCache.ttl;
  if (!fresh && live()) return accountCache.value;
  if (!fresh && accountInflight.key === key && accountInflight.promise) return accountInflight.promise;

  const seq = ++accountSeq;
  const promise = (async () => {
    const value = await readAccount(env);
    const known = live() && accountCache.value ? accountCache.value : null;
    /* Unknown never wipes a known answer that is still fresh. */
    if (!value && known) return known;
    /* A newer read already landed: keep it. */
    if (accountCache.key === key && accountCache.seq > seq) return accountCache.value;
    accountCache = { key, at: now(), ttl: value ? ACCOUNT_TTL_MS : ACCOUNT_UNKNOWN_TTL_MS, value, seq };
    return value;
  })();
  if (!fresh) accountInflight = { key, promise };
  try {
    return await promise;
  } finally {
    if (accountInflight.promise === promise) accountInflight = { key: null, promise: null };
  }
}

/* Configured, and Stripe has not paused charges on the account. */
export async function checkoutOpen(env) {
  if (!checkoutReady(env)) return false;
  const a = await accountStatus(env);
  return !a || a.chargesEnabled;
}

/* What a hold looks like in a log line and on the health page: never anything
   about the buyer, only Stripe's own reason code. */
export const holdReason = (a) =>
  `Stripe has paused charges on the account${a && a.disabledReason ? ` (${a.disabledReason})` : ""}`;

/* Stripe takes form encoding with bracketed keys: line_items[0][price_data][currency]. */
function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export async function stripe(env, method, path, params, { timeoutMs = 0 } = {}) {
  const problem = keyProblem(env);
  if (problem) throw new Error(problem);
  /* A deadline only where the caller asks for one (the account lookup): the
     payment calls keep waiting for Stripe's answer, as they always have. */
  const ctl = timeoutMs > 0 && typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  let r;
  try {
    r = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        ...(params ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      body: params ? form(params).toString() : undefined,
      ...(ctl ? { signal: ctl.signal } : {}),
    });
  } finally {
    if (timer) clearTimeout(timer);
  }
  const body = await r.json().catch(() => null);
  if (!r.ok) {
    const msg = body && body.error ? `${body.error.type || ""} ${body.error.message || ""}`.trim() : `HTTP ${r.status}`;
    throw new Error(`Stripe refused ${method} ${path}: ${msg}`);
  }
  return body;
}

const cents = (v) => Math.round(Number(v) * 100);

/* Ontario HST, as one Stripe tax rate. Named in STRIPE_HST_RATE if someone
   set one; otherwise found among the account's active rates (13%, exclusive,
   Ontario) or created once, then remembered for this isolate. Test and live
   are separate accounts as far as tax rates go, so the memory is per key. */
const HST = { display_name: "HST", percentage: 13, inclusive: false, country: "CA", state: "ON", jurisdiction: "ON", tax_type: "hst", description: "Ontario HST (nae-site)" };
let hstCache = { key: null, id: null };

const isHst = (r) => r && r.active === true && r.inclusive === false && Number(r.percentage) === HST.percentage
  && (r.state === "ON" || r.jurisdiction === "ON" || r.tax_type === "hst");

export async function hstRate(env) {
  if (/^txr_/.test(env.STRIPE_HST_RATE || "")) return env.STRIPE_HST_RATE;
  if (hstCache.key === env.STRIPE_SECRET_KEY && hstCache.id) return hstCache.id;
  const list = await stripe(env, "GET", "/tax_rates?active=true&inclusive=false&limit=100");
  let rate = ((list && list.data) || []).find(isHst);
  if (!rate) rate = await stripe(env, "POST", "/tax_rates", HST);
  hstCache = { key: env.STRIPE_SECRET_KEY, id: rate.id };
  return rate.id;
}

/* Where the buyer comes back to: a path on this site, never an address the
   request names, so the session cannot be used to send somebody elsewhere. */
function returnPath(p) {
  return typeof p === "string" && /^\/[A-Za-z0-9/_-]{0,200}$/.test(p) ? p : "/courses/";
}

/* "Course fee:900.00|Kit:300.00" - what the confirmation email itemises,
   carried on the session so the webhook does not need a second call. */
const itemsTag = (q) => q.items
  .map((i) => `${i.category === "PHYSICAL_GOODS" ? "Kit" : "Course fee"}:${i.unit_amount.value}`)
  .join("|");
const itemsFromTag = (s) => String(s || "").split("|").filter(Boolean).map((p) => {
  const i = p.lastIndexOf(":");
  return { label: p.slice(0, i), value: p.slice(i + 1) };
});

/* One structured line for every checkout session that was not made (index.js
   calls this on each non-200 from POST /api/checkout/session), so a failed
   attempt shows in the Worker logs: which status, why, and for which course
   or workshop. Nothing about the buyer goes in it - no email, name or IP -
   and anything email-shaped is stripped from the reason, because Stripe's
   own error text can quote the address it refused. */
const scrub = (t, max) => String(t == null ? "" : t).replace(/\S*@\S*/g, "[email]").slice(0, max);
export function logSessionFailure(status, reason, asked) {
  const a = asked && typeof asked === "object" ? asked : {};
  const line = { evt: "checkout_session_failed", status, reason: scrub(reason, 200) };
  if (typeof a.offer === "string" && a.offer) line.offer = scrub(a.offer, 60);
  else if (typeof a.courseId === "string" && a.courseId) line.course_id = scrub(a.courseId, 60);
  console.log(JSON.stringify(line));
}

/* POST /api/checkout/session { courseId, withKit, locationId, returnPath }
   or, for a prescheduled workshop, { offer, locationId, withKit }
   -> { url } of Stripe's hosted payment page. */
export async function createSession(request, env, quote, origin, catalogue = {}, { secondCourse = false, email = null } = {}) {
  let body;
  try { body = await request.json(); } catch (e) { return { status: 400, error: "Expected JSON" }; }

  const withKit = body.withKit === true;
  const locationId = typeof body.locationId === "string" ? body.locationId.slice(0, 40) : "";
  const offerId = typeof body.offer === "string" ? body.offer.slice(0, 40) : "";
  /* An offer's price is the offer's (blackfriday.js), never the request's. */
  const q = offerId ? offerQuote(catalogue, offerId, locationId, withKit) : quote(String(body.courseId || ""), withKit);
  if (q.error) return { status: q.status || 400, error: q.error };
  const courseId = offerId ? q.courseId : String(body.courseId || "");

  const back = origin + returnPath(offerId ? offerPath(q.offer) : body.returnPath);
  const meta = { course_id: courseId, with_kit: withKit ? "1" : "0", location_id: locationId, items: itemsTag(q) };
  if (offerId) meta.offer = offerId;
  /* Priced at the second-course rate (secondcourse.js): the webhook checks
     the total against that, and the email says which course it was. */
  /* A 12 days of Christmas price (holiday.js): the webhook checks the total
     at the time the session was made, and no code goes on top. */
  if (!offerId && q.deal) meta.deal = q.deal.id;
  /* Where the buyer came from (channel.js), for the weekly ROI sheet. Only a
     label: nothing about the price or the sale reads it. */
  const src = packSource(body.source);
  if (src) meta.src = src;
  if (secondCourse && !offerId && q.secondCourse) {
    meta.second_course = "1";
    /* The credit this session used, so the webhook prices it the same way. */
    if (q.secondCourse && Number(q.secondCourse.credit) > 0) meta.credit = q.secondCourse.credit;
  }
  /* The buyer's email from the course page (assets/checkout.js): handed to
     Stripe so it is not typed twice, and put on the lead record now, so a
     checkout that is never paid still leaves somebody staff can follow up.
     The signed-in account's email wins for a second-course price. */
  const buyerEmail = typeof body.email === "string" && /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(body.email.trim())
    ? body.email.trim().slice(0, 254) : null;
  const customerEmail = (meta.second_course && email) ? email : buyerEmail;
  /* The unticked "email me" box next to the email field (CASL express
     consent). Only a real true counts, and only with an address. */
  const news = body.news === true && !!buyerEmail;
  const taxRate = await hstRate(env);

  const session = await stripe(env, "POST", "/checkout/sessions", {
    mode: "payment",
    line_items: q.items.map((i) => ({
      quantity: 1,
      price_data: {
        currency: q.amount.currency_code.toLowerCase(),
        unit_amount: cents(i.unit_amount.value),
        product_data: { name: i.name },
      },
      tax_rates: [taxRate],
    })),
    /* The phone number is the second way to reach a new student, and the
       pipeline needs one; Stripe asks for it on its page. */
    phone_number_collection: { enabled: true },
    /* A box for a promotion code on Stripe's page. Codes are made in the
       Stripe dashboard (Product catalogue > Coupons), so an offer such as
       "$100 off" is honoured without changing a price here. HST is charged
       on the price after the discount. */
    /* Not on a prescheduled workshop: its price is already the promo price
       (the rule Black Friday set: codes were "not applicable on the above
       packages", Vagisha, 24 Nov). */
    /* Nor on a second course: its 20% is instead of a code, not on top. */
    /* Nor on a 12 days of Christmas price: deals don't stack. */
    allow_promotion_codes: !offerId && !meta.second_course && !meta.deal,
    /* The account that earned the second-course price is the one that pays. */
    ...(customerEmail ? { customer_email: customerEmail } : {}),
    /* One optional question on Stripe's page, for the ROI sheet: answers
       the visits a link cannot explain (a friend, a typed address). */
    custom_fields: [{
      key: "heard",
      label: { type: "custom", custom: "How did you hear about us?" },
      type: "dropdown",
      optional: true,
      dropdown: { options: HEARD.map(([value, label]) => ({ value, label })) },
    }],
    metadata: meta,
    /* Stripe's page is on another address (checkout.stripe.com). Say who is
       being paid, under the Pay button, so the change of address is not a
       surprise (17 Dec funnel review: most buyers left that page untouched). */
    custom_text: { submit: { message: "You're paying National Association of Estheticians Inc. (beautycourse.ca). Stripe handles the payment securely for us." } },
    /* On the payment too: refunds and disputes arrive naming the payment,
       and this says which course it was without a lookup. */
    payment_intent_data: { metadata: { course_id: courseId, with_kit: meta.with_kit, ...(offerId ? { offer: offerId } : {}),
      ...(meta.second_course ? { second_course: "1" } : {}) } },
    success_url: `${back}?paid={CHECKOUT_SESSION_ID}`,
    cancel_url: `${back}?checkout=cancelled`,
  });
  if (buyerEmail) {
    const total = q.amount && q.amount.value;
    await noteLead(env, {
      email: buyerEmail, courseId, locationId: locationId || null, source: "checkout", stage: "new",
      /* Where they came from (channel.js), for the ROI sheet. */
      channel: channelOf(unpackSource(src)), src: src ? JSON.stringify(unpackSource(src)) : null,
      event: { kind: "checkout started", detail: `Opened Stripe checkout for ${q.items[0].name}${withKit ? " with kit" : ""}${total ? ` (${total} ${q.amount.currency_code})` : ""}, not paid yet` },
      ...(news ? { consent: "express" } : {}),
    });
  }
  return { status: 200, url: session.url, id: session.id };
}

/* GET /api/checkout/session?id=cs_... - what the page shows when the buyer
   comes back. Read-only, and decides nothing: the webhook records the sale. */
/* Settled: the money is in, or there is none to take. A 100%-off promotion
   code (a scholarship award, a staff test) completes the session with
   payment_status "no_payment_required" and no PaymentIntent; that is an
   enrolment like any other (Stripe: Checkout no-cost orders). */
const settled = (s) => s.payment_status === "paid"
  || (s.status === "complete" && s.payment_status === "no_payment_required");

export async function sessionStatus(env, id) {
  if (!/^cs_(test|live)_[A-Za-z0-9]{10,200}$/.test(id || "")) return { status: 400, error: "Missing session id" };
  const s = await stripe(env, "GET", `/checkout/sessions/${id}`);
  const md = s.metadata || {};
  return {
    status: 200,
    paid: settled(s),
    /* Complete but not yet paid: a bank debit that takes days to clear. */
    pending: s.status === "complete" && s.payment_status === "unpaid",
    reference: s.payment_intent || s.id,
    total: s.amount_total == null ? null : (s.amount_total / 100).toFixed(2),
    currency: (s.currency || "cad").toUpperCase(),
    courseId: md.course_id || null,
    withKit: md.with_kit === "1",
    items: itemsFromTag(md.items),
  };
}

/* ------------------------------------------------------------------ webhook */

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/* Constant-time: how long a comparison takes must not say how much of a
   forged signature was right. */
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* Stripe-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">[,v1=...]
   More than one v1 appears while a rolled secret is still valid. */
export async function verifySignature(payload, header, secret, now = Date.now()) {
  if (!secret || !header) return false;
  let t = null;
  const sigs = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === "t") t = v;
    else if (k === "v1") sigs.push(v);
  }
  if (!t || !/^\d+$/.test(t) || !sigs.length) return false;
  if (Math.abs(now / 1000 - Number(t)) > TOLERANCE_SECONDS) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`)));
  return sigs.some((s) => same(s, expected));
}

/* The sale as enrolments.js takes it, from a Checkout Session. */
function saleFrom(s, catalogue) {
  const md = s.metadata || {};
  const cd = s.customer_details || {};
  const course = (catalogue.courses || {})[md.course_id || ""] || {};
  const money = (c) => (c == null ? null : c / 100);
  /* A prescheduled workshop: named as the workshop, not the full course it
     belongs to, and carrying its date for the booking and the email. */
  const offer = md.offer ? findOffer(catalogue, md.offer) : null;
  const studio = ((catalogue.studios || {})[md.location_id || ""] || {}).name || "";
  return {
    provider: "stripe",
    sessionId: s.id,
    paymentIntent: typeof s.payment_intent === "string" ? s.payment_intent : (s.payment_intent && s.payment_intent.id) || null,
    courseId: md.course_id || "",
    courseName: offer ? `${offer.title} (Prescheduled workshop)` : (course.name || md.course_id || ""),
    offer: offer ? offer.id : null,
    workshop: offer ? {
      startsAt: `${offer.date}T${offer.start}`, endsAt: `${offer.date}T${offer.end}`, days: workshopDays(offer),
      text: `${whenText(offer)}${offer.venue ? ", pop-up at " + offer.venue : ""}${studio ? ", " + studio : ""}`,
    } : null,
    withKit: md.with_kit === "1",
    secondCourse: md.second_course === "1",
    credit: Number(md.credit) || 0,
    locationId: md.location_id || null,
    currency: (s.currency || "cad").toUpperCase(),
    subtotal: money(s.amount_subtotal),
    tax: money((s.total_details || {}).amount_tax),
    discount: money((s.total_details || {}).amount_discount) || null,
    total: money(s.amount_total),
    payerName: cd.name || null,
    payerEmail: cd.email || null,
    paymentStatus: s.payment_status || null,
    items: itemsFromTag(md.items),
    paidAt: new Date((s.created || Date.now() / 1000) * 1000).toISOString(),
    livemode: s.livemode === true,
    ...attribution(s),
  };
}

/* Where the buyer came from: the page's touches (metadata src) and their
   answer to "How did you hear about us?" on Stripe's page. */
function attribution(s) {
  const md = s.metadata || {};
  const field = (s.custom_fields || []).find((f) => f && f.key === "heard");
  const heard = (field && field.dropdown && field.dropdown.value) || null;
  const src = md.src ? unpackSource(md.src) : null;
  return { channel: channelOf(src, heard), src: src ? JSON.stringify(src) : null, heard };
}

/* The buyer, onto the lead record: enrolled once paid, and the sale linked
   to them. A debit still clearing leaves them where they were, with a note. */
async function leadFromSale(env, sale, paid) {
  const lead = await noteLead(env, {
    email: sale.payerEmail, name: sale.payerName, courseId: sale.courseId, locationId: sale.locationId,
    source: "checkout", stage: paid ? "enrolled" : "new",
    event: paid
      ? { kind: "paid", detail: `Paid ${sale.total != null ? sale.total.toFixed(2) : "?"} ${sale.currency} for ${sale.courseName}${sale.withKit ? " with kit" : ""}` }
      : { kind: "payment pending", detail: `Bank payment for ${sale.courseName} is clearing` },
    consent: paid ? "implied_purchase" : null,
    channel: sale.channel, src: sale.src, heard: sale.heard,
  });
  if (lead && env.ENROLMENTS) {
    try { await env.ENROLMENTS.prepare("UPDATE enrolments SET lead_id = ? WHERE stripe_session_id = ?").bind(lead.id, sale.sessionId).run(); }
    catch (e) { console.error("enrolment not linked to its lead:", sale.sessionId, e.message); }
  }
}

/* The session was made by this Worker from the price list, so its total can
   only differ from today's quote if the price list or the tax rate changed
   in between - or the tax rate in the Dashboard is not 13%. The money has
   moved either way, so it is recorded; the mismatch is made loud. */
function checkAgainstQuote(sale, quote, catalogue) {
  /* A promotion code makes the total differ on purpose; Stripe applied it. */
  if (sale.discount) return;
  const q = sale.offer
    ? offerQuote(catalogue, sale.offer, sale.locationId, sale.withKit, { ignoreEnd: true })
    : quote(sale.courseId, sale.withKit, { secondCourse: sale.secondCourse, credit: sale.credit, now: Date.parse(sale.paidAt) });
  if (q.error) {
    console.error("stripe: paid session names a course the price list refuses -", sale.sessionId, sale.courseId, q.error);
    return;
  }
  if (cents(q.amount.value) !== Math.round((sale.total || 0) * 100)) {
    console.error(`stripe: paid ${sale.total} but the price list says ${q.amount.value} -`, sale.sessionId,
      "(check the HST tax rate in Stripe is 13% exclusive)");
  }
}

/* POST /api/stripe/webhook. Answers 2xx for anything verified, handled or
   not, so Stripe stops retrying; 400 for anything it cannot prove came from
   Stripe. Database work is a few milliseconds; email goes after the answer. */
/* A paid workshop books the student into it: it shows in their courses, and
   the booking engine keeps the studio's room for it. A failure is logged and
   never undoes the sale; the Students app shows the enrolment either way. */
async function bookWorkshop(env, sale, bookingConfig) {
  if (!sale.workshop || !env.ENROLMENTS) return;
  try {
    /* One booking per day the workshop runs (most run one day). */
    for (const d of sale.workshop.days || [{ start: sale.workshop.startsAt, end: sale.workshop.endsAt }]) {
      await recordWorkshop(env.ENROLMENTS, bookingConfig, {
        courseId: sale.courseId, locationId: sale.locationId, start: d.start, end: d.end,
        email: sale.payerEmail, name: sale.payerName, note: `Prescheduled workshop (${sale.offer})`,
      });
    }
  } catch (e) {
    console.error("workshop paid but not booked:", sale.sessionId, e.message);
  }
}

export async function handleWebhook(request, env, ctx, { catalogue, quote, taxLabel, bookingConfig = {} }) {
  const payload = await request.text();
  const ok = await verifySignature(payload, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET);
  if (!ok) {
    console.error("stripe: webhook signature refused");
    return { status: 400, body: { error: "Bad signature" } };
  }
  let event;
  try { event = JSON.parse(payload); } catch (e) { return { status: 400, body: { error: "Bad JSON" } }; }

  const obj = (event.data || {}).object || {};
  const confirm = (sale) => tellEnrolment(env, ctx, enrolmentNotice(sale, catalogue, taxLabel));

  switch (event.type) {
    case "checkout.session.completed": {
      const sale = saleFrom(obj, catalogue);
      const paid = settled({ status: "complete", ...obj });
      sale.stage = paid ? "paid" : "payment pending";
      const rec = await recordEnrolment(env, sale);
      if (paid) checkAgainstQuote(sale, quote, catalogue);
      /* Confirmed once: a redelivered event finds the row already there. */
      if (rec !== "repeat") await leadFromSale(env, sale, paid);
      if (paid && rec !== "repeat") await bookWorkshop(env, sale, bookingConfig);
      if (paid && rec !== "repeat") confirm(sale);
      break;
    }
    case "checkout.session.async_payment_succeeded": {
      /* A bank debit cleared days after checkout. Recorded now if the
         completed event was missed; confirmed only on the move to paid. */
      const sale = saleFrom(obj, catalogue);
      sale.stage = "paid";
      const rec = await recordEnrolment(env, sale);
      const moved = rec === "new" ? 1 : await setStage(env, { sessionId: obj.id }, "paid", obj.payment_status);
      checkAgainstQuote(sale, quote, catalogue);
      if (moved) await leadFromSale(env, sale, true);
      if (moved && rec !== "failed") await bookWorkshop(env, sale, bookingConfig);
      if (moved && rec !== "failed") confirm(sale);
      break;
    }
    case "checkout.session.async_payment_failed": {
      const sale = saleFrom(obj, catalogue);
      sale.stage = "payment failed";
      if ((await recordEnrolment(env, sale)) === "repeat") {
        await setStage(env, { sessionId: obj.id }, "payment failed", obj.payment_status);
      }
      console.error("stripe: delayed payment failed -", obj.id);
      break;
    }
    case "charge.refunded": {
      const full = obj.refunded === true;
      const n = await setStage(env, { paymentIntent: obj.payment_intent }, full ? "refunded" : "partly refunded", null);
      if (!n) console.log("stripe: refund for a payment not recorded here -", obj.payment_intent);
      break;
    }
    case "charge.dispute.created": {
      await setStage(env, { paymentIntent: obj.payment_intent }, "disputed", null);
      /* Disputes have a deadline for evidence; until the pipeline alerts on
         stages, the log is where this shows. */
      console.error("stripe: DISPUTE opened -", obj.payment_intent, obj.reason, "respond in the Dashboard before the deadline");
      break;
    }
    case "charge.dispute.closed": {
      const stage = obj.status === "won" ? "paid" : obj.status === "lost" ? "dispute lost" : "disputed";
      await setStage(env, { paymentIntent: obj.payment_intent }, stage, null);
      break;
    }
    default:
      /* Not one the endpoint subscribes to; acknowledged so it is not retried. */
      break;
  }
  return { status: 200, body: { received: true } };
}

/* GET /api/checkout/health - is checkout configured and does Stripe accept
   the key? Says nothing secret: presence, the mode, and what the tax rate is. */
export async function health(env) {
  const out = {
    mode: stripeMode(env),
    enabled: env.CHECKOUT_ENABLED === "true",
    keyProblem: keyProblem(env),
    webhookSecretSet: !!env.STRIPE_WEBHOOK_SECRET,
  };
  if (out.keyProblem) return { ...out, ok: false, reason: out.keyProblem };
  try {
    const id = await hstRate(env);
    const r = await stripe(env, "GET", `/tax_rates/${id}`);
    out.hstRate = { percentage: r.percentage, inclusive: r.inclusive, active: r.active, name: r.display_name };
    const right = Number(r.percentage) === 13 && r.inclusive === false && r.active === true;
    if (!right) return { ...out, ok: false, reason: "the tax rate is not an active, exclusive 13%" };
    if (!out.webhookSecretSet) return { ...out, ok: false, reason: "STRIPE_WEBHOOK_SECRET is not set" };
    /* Fresh, not the remembered answer: this page is where a hold is checked.
       If Stripe cannot be asked just now, a known answer that is still fresh
       stands. */
    const a = await accountStatus(env, { fresh: true });
    out.account = a
      ? { chargesEnabled: a.chargesEnabled, payoutsEnabled: a.payoutsEnabled, disabledReason: a.disabledReason, pastDue: a.pastDue }
      : null;
    if (a && !a.chargesEnabled) return { ...out, ok: false, reason: holdReason(a) };
    return { ...out, ok: out.enabled, reason: out.enabled ? "ready" : "CHECKOUT_ENABLED is not true" };
  } catch (e) {
    return { ...out, ok: false, reason: e.message };
  }
}
