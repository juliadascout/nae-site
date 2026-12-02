import { whoIs } from "./welcome.js";

/* 20% off the course fee of a second course (Kalleigh to a student, 2 Dec
   2026: "If you are registering in two courses, you'll save 20% off course
   enrollment fee").

   Checkout takes one course at a time, so the saving comes on the next
   course a student buys, on that course's own page and checkout (Jules,
   2 Dec: the discount applies after they have bought a course, and each
   course keeps its own checkout). It is the Worker that knows who has
   bought what, so it is the Worker that prices it:

   - The student is signed in to their website account, with the email
     address confirmed (the same proof the welcome code asks for).
   - That address has paid for a different course: a paid website
     enrolment, or a course the team recorded as paid in the Students app
     (cash, e-transfer).
   - A Black Friday workshop is neither: it was a fixed-price offer, so it
     does not count as the first course and cannot be discounted again.
   - 20% comes off the course fee only. The kit is full price ("course
     enrollment fee"), and HST is charged on what is left.
   - It replaces promotion codes on that checkout rather than stacking with
     them; the welcome code is for first-time customers anyway.

   Signed out, or nothing bought yet, the price is exactly what it was. */

export const SECOND_COURSE = { percent: 20 };
const WORKSHOP = /\(Black Friday workshop\)\s*$/;

/* The catalogue courses this address has paid for. */
export async function coursesBought(db, email) {
  const owned = new Set();
  if (!db || !email) return owned;
  const who = String(email).toLowerCase();
  const { results } = await db.prepare(
    `SELECT course_id, course_name FROM enrolments
      WHERE lower(payer_email) = ? AND stage = 'paid' AND provider <> 'paypal'`,
  ).bind(who).all();
  for (const r of results || []) if (r.course_id && !WORKSHOP.test(r.course_name || "")) owned.add(r.course_id);
  /* Paid in person and recorded by the team (nae-inc Students). The table is
     the apps'; it may not exist yet. */
  try {
    const { results: kept } = await db.prepare(
      `SELECT c.course_id FROM student_courses c JOIN leads l ON l.id = c.lead_id
        WHERE lower(l.email) = ? AND c.paid = 'yes' AND c.status <> 'cancelled' AND c.course_id IS NOT NULL`,
    ).bind(who).all();
    for (const r of kept || []) owned.add(r.course_id);
  } catch (e) { /* no Students records yet */ }
  return owned;
}

/* Does this request's student get 20% off this course? Never throws: when
   it cannot tell, the answer is no, and the price is the ordinary one. */
export async function secondCourse(request, env, courseId) {
  const out = { signedIn: false, eligible: false, percent: SECOND_COURSE.percent, email: null };
  try {
    const u = await whoIs(request, env);
    if (!u || !u.email) return out;
    out.signedIn = true;
    if (!u.emailVerified || !courseId) return out;
    const owned = await coursesBought(env.ENROLMENTS, u.email);
    out.eligible = [...owned].some((id) => id !== courseId);
    if (out.eligible) out.email = String(u.email).toLowerCase();
  } catch (e) {
    console.error("second-course discount not checked:", e.message);
  }
  return out;
}
