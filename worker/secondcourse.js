import { whoIs } from "./welcome.js";

/* Two or more courses: 20% off the total spend on course fees (Kalleigh to a
   student, 2 Dec 2026: "If you are registering in two courses, you'll save
   20% off course enrollment fee"; Jules, 2 Dec: 20% off total spend, course
   fees only, the first course's share credited on the second checkout).

   Checkout takes one course at a time, so the first course is paid in full.
   When the same student buys another course, that checkout takes off:
     - 20% of this course's fee, and
     - a credit of 20% of the fee of every course they bought at full price
       before, given once.
   So once two courses are bought, every course fee has cost 20% less.

   It is the Worker that knows who bought what, so it is the Worker that
   prices it (index.js quote()):
   - Signed in to the website account, email address confirmed (the same
     proof the welcome code asks for).
   - A paid course on that address that is not the one being bought: a paid
     website enrolment, or a course the team marked paid in Students (cash,
     e-transfer).
   - A Black Friday workshop is not a course here: a fixed-price offer, it
     earns no credit and is never discounted again. Nor does an old PayPal
     record or a payment still pending.
   - Course fees only: kits are full price; HST is on what is left.
   - Instead of a promotion code, never on top.

   How the credit is given once, with nothing new in the database: a sale
   priced this way is recorded with source "checkout-multi" (stripe.js), and
   what its course line actually took off beyond its own 20% is read back
   from its subtotal. Credit still owed = 20% of every full-price course fee,
   less what multi-course sales have already taken off. A course line never
   goes below $0; anything left carries to the next course. Fees are today's
   catalogue prices.

   Signed out, or nothing bought yet, the price is exactly what it was. */

export const SECOND_COURSE = { percent: 20 };
export const MULTI_SOURCE = "checkout-multi";
const WORKSHOP = /\((?:Black Friday|Prescheduled) workshop\)\s*$/;
const r2 = (n) => Math.round(n * 100) / 100;

/* What this address has bought, and the credit still owed to it. */
export async function multiCourse(db, email, catalogue) {
  const out = { owned: new Set(), credit: 0 };
  if (!db || !email) return out;
  const who = String(email).toLowerCase();
  const courses = (catalogue && catalogue.courses) || {};
  const fee = (id) => Number((courses[id] || {}).price) || 0;
  const pct = SECOND_COURSE.percent / 100;
  const full = new Set();
  let given = 0;
  const { results } = await db.prepare(
    `SELECT course_id, course_name, source, subtotal, with_kit FROM enrolments
      WHERE lower(payer_email) = ? AND stage = 'paid' AND provider <> 'paypal'`,
  ).bind(who).all();
  for (const row of results || []) {
    if (!row.course_id || WORKSHOP.test(row.course_name || "")) continue;
    out.owned.add(row.course_id);
    if (row.source === MULTI_SOURCE) {
      const kit = row.with_kit ? Number((courses[row.course_id] || {}).kitCost) || 0 : 0;
      const line = (Number(row.subtotal) || 0) - kit;
      given += Math.max(0, fee(row.course_id) * (1 - pct) - line);
    } else {
      full.add(row.course_id);
    }
  }
  /* Paid in person and recorded by the team (nae-inc Students). The table is
     the apps'; it may not exist yet. */
  try {
    const { results: kept } = await db.prepare(
      `SELECT c.course_id FROM student_courses c JOIN leads l ON l.id = c.lead_id
        WHERE lower(l.email) = ? AND c.paid = 'yes' AND c.status <> 'cancelled' AND c.course_id IS NOT NULL`,
    ).bind(who).all();
    for (const row of kept || []) {
      if (!out.owned.has(row.course_id)) full.add(row.course_id);
      out.owned.add(row.course_id);
    }
  } catch (e) { /* no Students records yet */ }
  const owed = [...full].reduce((s, id) => s + fee(id) * pct, 0);
  out.credit = Math.max(0, r2(owed - given));
  return out;
}

/* Does this request's student get the multi-course price for this course,
   and how much credit comes with it? Never throws: when it cannot tell, the
   answer is no, and the price is the ordinary one. */
export async function secondCourse(request, env, courseId, catalogue) {
  const out = { signedIn: false, eligible: false, credit: 0, percent: SECOND_COURSE.percent, email: null };
  try {
    const u = await whoIs(request, env);
    if (!u || !u.email) return out;
    out.signedIn = true;
    if (!u.emailVerified || !courseId) return out;
    const m = await multiCourse(env.ENROLMENTS, u.email, catalogue);
    out.eligible = [...m.owned].some((id) => id !== courseId);
    if (out.eligible) {
      out.credit = m.credit;
      out.email = String(u.email).toLowerCase();
    }
  } catch (e) {
    console.error("multi-course discount not checked:", e.message);
  }
  return out;
}
