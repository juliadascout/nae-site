import prices from "./prices.json";
import { ACCOUNT_PATHS, toAccounts } from "./accounts.js";
import { myCourses } from "./mycourses.js";
import { ENQUIRY_PATH, handleEnquiry } from "./enquiries.js";
import { SCHOLARSHIP_PATH, handleScholarship } from "./scholarship.js";
import { TEACH_PATH, APPLIED_PATH, handleTeach, handleApplied } from "./instructors.js";
import careers from "./careers.json";
import { SIMULATE_PATH, handleTestPurchase, isSimulated, simulatedStatus } from "./simulate.js";
import { BOOKING_PREFIX, handleBooking } from "./booking.js";
import bookingConfig from "./booking-config.json";
import classes from "./classes.json";
import { checkoutReady, checkoutOpen, accountStatus, holdReason, stripeMode, createSession, sessionStatus, handleWebhook, health, logSessionFailure } from "./stripe.js";
import { BF_PATH } from "./blackfriday.js";
import { WELCOME_PATH, handleWelcome } from "./welcome.js";
import { SECOND_COURSE, secondCourse } from "./secondcourse.js";
import { loadLive, classesPage, isRegionPage } from "./workshops.js";
import { holidayDeal, dealTag } from "./holiday.js";
import { ROI_PATH, handleRoi } from "./roi.js";
import { SITE_CHANGE_PATH, handleSiteChange } from "./sitechange.js";

/* The site is static. This Worker serves it, and adds the endpoints a
   checkout needs, because a checkout cannot be done safely from the page alone:
   the amount has to be decided somewhere the buyer cannot reach.

   Payment is Stripe Checkout (stripe.js). PayPal was replaced on 29 Oct 2026:
   Google Calendar's paid bookings take Stripe only, and one processor is one
   set of payouts and refunds to reconcile.

   Everything that is not /api/ falls through to the static assets exactly as
   before, so the Worker is invisible until checkout is switched on. */

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

/* Client-facing errors say what the caller can act on and nothing else. The
   detail goes to the log, where it is useful and not public. */
const fail = (status, message, detail) => {
  if (detail) console.error("checkout:", message, "—", detail);
  return json({ error: message }, status);
};

/* Ontario HST at 13%, which is what this charges. It was confirmed on
   18 Sept that HST applies to course fees; NAE's accountant should confirm
   that before any live payment. If the answer differs, this one number is
   the change. */
const TAX_PERCENT = 13;

const money = (n) => (Math.round(n * 100) / 100).toFixed(2);

/* Price the order here, from the build-time catalogue. The request names a
   course and says whether the kit is wanted; it never names an amount. */
function quote(courseId, withKit, { secondCourse = false, credit = 0, now = Date.now() } = {}) {
  const c = prices.courses[courseId];
  if (!c) return { error: "Unknown course" };

  /* The guideline's wording is "less than $2,000", so a fee of exactly the cap
     is over it, not on it (second review, 1 Oct 2026; this reverses an earlier
     reading that $2,000 itself was allowed). A course priced at or over the cap
     is not taken online unless it carries capAck - booking a call still works.
     The build applies the same test and leaves "Buy now" off those pages, so
     the page never offers what this would refuse. Better a refused payment
     than a wrong one. */
  if (c.price >= prices.cap && !c.capAck) {
    return { error: "This course cannot be paid for online" };
  }

  /* Two or more courses: 20% off this course fee, less any credit still owed
     for courses bought at full price before; never the kit, never below $0
     (secondcourse.js says who qualifies and what credit is owed). */
  let off = secondCourse ? Math.round(c.price * SECOND_COURSE.percent) / 100 : 0;
  let used = secondCourse ? Math.min(Math.max(0, Number(credit) || 0), c.price - off) : 0;
  let fee = Math.round((c.price - off - used) * 100) / 100;
  /* 12 days of Christmas (holiday.js): instead of the multi-course discount,
     never on top - whichever is cheaper for the buyer. */
  let deal = holidayDeal(prices, courseId, now);
  if (deal && deal.price <= fee) {
    secondCourse = false; off = 0; used = 0; fee = deal.price;
  } else deal = null;
  const items = [
    {
      name: (secondCourse ? `${c.name.slice(0, 90)} (${SECOND_COURSE.percent}% multi-course discount)`
        : deal ? `${c.name.slice(0, 80)} (${dealTag(deal)})` : c.name).slice(0, 127),
      quantity: "1",
      /* The category says which line is the course and which the kit
         (stripe.js labels the confirmation's lines from it). */
      category: "DIGITAL_GOODS",
      unit_amount: { currency_code: prices.currency, value: money(fee) },
    },
  ];

  /* The site says kits are optional and never part of the course fee, and the
     business discounts tuition and kits differently. So the kit is its own
     line, never folded into the course amount. */
  if (withKit && c.hasKit && c.kitCost > 0) {
    items.push({
      name: `${c.name} — kit`.slice(0, 127),
      quantity: "1",
      category: "PHYSICAL_GOODS",
      unit_amount: { currency_code: prices.currency, value: money(c.kitCost) },
    });
  }

  const subtotal = items.reduce((s, i) => s + Number(i.unit_amount.value), 0);

  /* See TAX_PERCENT: the rate is one number so a different answer is a
     one-line change rather than a re-plumb. */
  const tax = Math.round(subtotal * TAX_PERCENT) / 100;

  return {
    course: c,
    items,
    deal,
    secondCourse: secondCourse ? { percent: SECOND_COURSE.percent, off: money(off), credit: money(used), saved: money(c.price - fee) } : null,
    amount: {
      currency_code: prices.currency,
      value: money(subtotal + tax),
      breakdown: {
        item_total: { currency_code: prices.currency, value: money(subtotal) },
        tax_total: { currency_code: prices.currency, value: money(tax) },
      },
    },
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    /* The site can be built for a subfolder (NAE_BASE in the build). Give the
       Worker the same value as SITE_BASE and the API answers under it too;
       unset, routing is exactly as before. */
    const base = (env.SITE_BASE || "").replace(/\/+$/, "");
    const path = base && url.pathname.startsWith(base + "/") ? url.pathname.slice(base.length) : url.pathname;

    /* The prescheduled workshops are edited in the apps (workshops.js):
       checkout, the webhook, test purchases and booking read the live list.
       Read once per request, and only by the calls that need it. */
    let liveP = null;
    const live = () => (liveP ||= loadLive(env, prices, classes));

    if (path.startsWith("/api/")) {
      if (ACCOUNT_PATHS.has(path)) return toAccounts(request, env, path);
      /* A student's $50 welcome code (welcome.js). */
      if (path === WELCOME_PATH) {
        try { return await handleWelcome(request, env); }
        catch (e) { return fail(500, "Not available just now", e.message); }
      }
      /* What this signed-in person has bought, for the account page. */
      if (path === "/api/account/courses" && request.method === "GET") return myCourses(request, env, prices);
      /* A change to the website, asked for by staff on their account page (sitechange.js). */
      if (path === SITE_CHANGE_PATH && request.method === "POST") {
        try { return await handleSiteChange(request, env, ctx); }
        catch (e) { return fail(500, "Not available just now", e.message); }
      }
      /* A question from the Contact page (enquiries.js). */
      if (path === ENQUIRY_PATH && request.method === "POST") {
        return handleEnquiry(request, env, ctx, prices);
      }
      /* The weekly numbers for the ROI sheet (roi.js): counts only, behind a
         secret the sheet's script holds. */
      if (path === ROI_PATH) {
        try { return await handleRoi(request, env, url, { catalogue: (await live()).catalogue, bookingConfig }); }
        catch (e) { return fail(500, "Not available just now", e.message); }
      }
      /* A scholarship application from /scholarship/ (scholarship.js). */
      if (path === SCHOLARSHIP_PATH && request.method === "POST") {
        return handleScholarship(request, env, ctx, prices);
      }
      /* An application to teach, from /careers/apply/ (instructors.js). */
      if (path === TEACH_PATH && request.method === "POST") {
        return handleTeach(request, env, ctx, prices, careers);
      }
      if (path === APPLIED_PATH) {
        try { return await handleApplied(request, env, careers); }
        catch (e) { return fail(500, "Not available just now", e.message); }
      }
      if (path === "/api/checkout/config" && request.method === "GET") {
        /* Shut while Stripe holds the account (stripe.js accountStatus): the
           page then shows Book a call only, not a Pay button that fails. */
        return json({ currency: prices.currency, mode: stripeMode(env), enabled: await checkoutOpen(env) });
      }
      /* Is checkout configured, and does Stripe accept the key and the tax
         rate? A checkout that fails gives the buyer a generic apology by
         design, so this is how a wrong secret is told from a bad request. */
      if (path === "/api/checkout/health" && request.method === "GET") {
        return json(await health(env));
      }

      /* What will I be charged? Answered by the same quote() the session uses,
         so the total on the page and the total charged cannot disagree. */
      if (path === "/api/checkout/quote" && request.method === "GET") {
        const id = url.searchParams.get("courseId") || "";
        /* Signed in with a course already bought: the second-course price. */
        const sc = await secondCourse(request, env, id, prices);
        const q = quote(id, url.searchParams.get("kit") === "1", { secondCourse: sc.eligible, credit: sc.credit });
        if (q.error) return fail(400, q.error);
        return json({
          signedIn: sc.signedIn,
          secondCourse: q.secondCourse,
          deal: q.deal ? { day: q.deal.day, label: q.deal.label, title: q.deal.title, regular: q.deal.regular, saved: q.deal.saved, endsText: q.deal.endsText } : null,
          currency: q.amount.currency_code,
          items: q.items.map((i) => ({ name: i.name, value: i.unit_amount.value })),
          subtotal: q.amount.breakdown.item_total.value,
          taxPercent: TAX_PERCENT,
          tax: q.amount.breakdown.tax_total.value,
          total: q.amount.value,
        });
      }
      if (path === "/api/checkout/session" && request.method === "POST") {
        /* What was asked for, read once: the second-course answer below uses
           it, and so does the log line for a session that could not be made. */
        const peek = await request.clone().json().catch(() => ({}));
        const refuse = (status, message, detail) => {
          logSessionFailure(status, detail || message, peek);
          return fail(status, message, detail);
        };
        if (!checkoutReady(env)) return refuse(503, "Checkout is not open yet");
        const account = await accountStatus(env);
        if (account && !account.chargesEnabled) {
          return refuse(503, "Online payment is paused just now", holdReason(account));
        }
        try {
          /* The same second-course answer the quote gave, worked out again
             here: the page's word for it is never taken. */
          const sc = peek && !peek.offer ? await secondCourse(request, env, String(peek.courseId || ""), prices) : { eligible: false };
          const priced = (id, kit) => quote(id, kit, { secondCourse: sc.eligible, credit: sc.credit });
          const r = await createSession(request, env, priced, url.origin + base, (await live()).catalogue,
            sc.eligible ? { secondCourse: true, email: sc.email } : {});
          return r.error ? refuse(r.status, r.error) : json({ url: r.url });
        } catch (e) {
          return refuse(502, "Could not start the payment", e.message);
        }
      }
      if (path === "/api/checkout/session" && request.method === "GET") {
        try {
          const id = url.searchParams.get("id") || "";
          /* A staff test purchase never went near Stripe (simulate.js). */
          const r = isSimulated(id) ? await simulatedStatus(env, id) : await sessionStatus(env, id);
          if (r.error) return fail(r.status, r.error);
          const { status, ...body } = r;
          return json(body);
        } catch (e) {
          return fail(502, "Could not check the payment", e.message);
        }
      }
      /* Booking course sessions, for students who have paid (booking.js). */
      if (path.startsWith(BOOKING_PREFIX)) {
        try {
          return await handleBooking(request, env, new URL(base ? url.origin + path + url.search : url), bookingConfig, { ctx, catalogue: (await live()).catalogue, classes: (await live()).classes });
        } catch (e) {
          return fail(500, "Booking did not go through", e.message);
        }
      }
      /* Staff only: everything after a payment, without Stripe (simulate.js). */
      if (path === SIMULATE_PATH && request.method === "POST") {
        try {
          return await handleTestPurchase(request, env, ctx, { catalogue: (await live()).catalogue, quote, taxLabel: `HST (${TAX_PERCENT}%)`, bookingConfig });
        } catch (e) {
          return fail(500, "The test purchase did not go through", e.message);
        }
      }
      /* Stripe's signed notice that a session is paid, a debit cleared or
         failed, a payment was refunded or disputed. The only thing that
         records a sale. */
      if (path === "/api/stripe/webhook" && request.method === "POST") {
        /* An unexpected failure answers 500, so Stripe retries the event
           (for up to three days) rather than it being lost. */
        try {
          const r = await handleWebhook(request, env, ctx, {
            catalogue: (await live()).catalogue, quote, taxLabel: `HST (${TAX_PERCENT}%)`, bookingConfig,
          });
          return json(r.body, r.status);
        } catch (e) {
          return fail(500, "Webhook not processed", e.message);
        }
      }
      return fail(404, "No such endpoint");
    }

    /* Black Friday 2026 is over (it ended December 2, and its last workshop
       ran December 15). Old links and posts land on the dated workshops
       instead, for good; the query string rides along (utm tags, ?paid=). */
    if (path === BF_PATH.slice(0, -1) || path.startsWith(BF_PATH)) {
      return Response.redirect(url.origin + base + "/classes/" + url.search, 301);
    }

    /* /classes/ and the regional pages with the live workshops (workshops.js). */
    if (path === "/classes/" || path === "/classes" || path === "/classes/index.html" || isRegionPage(path)) {
      try { return await classesPage(request, env, prices, classes); }
      catch (e) { console.error("classes page:", e && e.message); return env.ASSETS.fetch(request); }
    }

    return env.ASSETS.fetch(request);
  },
};
