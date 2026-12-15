/* Courses the team recorded by hand in the apps (nae-inc Students:
   student_courses), for a signed-in website account.

   Why (Julia, 15 Dec 2026): a student who paid in person was added and marked
   paid in Students, but the website only knew online checkout sales
   (enrolments), so her account could neither see the course nor book it.

   Who the account belongs to is matched on every address the team keeps for
   the student - the main one and "other emails" - and Gmail addresses are
   compared the way Gmail delivers them: dots and a "+tag" in the name do not
   matter, and googlemail.com is gmail.com. So "a.b@gmail.com" and
   "ab@gmail.com" are one inbox and one student.

   Only courses marked paid and not cancelled count. The tables are the apps';
   if they are missing or unreadable the answer is "none", never an error. */

/* One key per inbox. Lower case everywhere; Gmail's own rules for Gmail. */
export function inboxKey(email) {
  const e = String(email || "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return e;
  let name = e.slice(0, at);
  const domain = e.slice(at + 1);
  if (domain !== "gmail.com" && domain !== "googlemail.com") return e;
  name = name.split("+")[0].replace(/\./g, "");
  return `${name}@gmail.com`;
}

const list = (v) => {
  if (!v) return [];
  try { const a = JSON.parse(v); return Array.isArray(a) ? a : []; } catch (e) { return []; }
};

/* Still to be trained: these may book sessions. */
export const BOOKABLE = new Set(["enrolled", "in_training"]);

export async function recordedCourses(db, email) {
  const key = inboxKey(email);
  if (!db || !key || !key.includes("@")) return [];
  const pick = `SELECT c.course_id, c.location_id, c.status, c.kit, c.created_at, l.email AS lead_email %X%
                  FROM student_courses c JOIN leads l ON l.id = c.lead_id %J%
                 WHERE c.paid = 'yes' AND c.status <> 'cancelled' AND c.course_id IS NOT NULL`;
  let rows;
  try {
    ({ results: rows } = await db.prepare(pick
      .replace("%X%", ", x.other_emails, x.merged_into")
      .replace("%J%", "LEFT JOIN student_extras x ON x.lead_id = l.id")).all());
  } catch (e) {
    /* No "other emails" table yet: the main address alone. */
    try {
      ({ results: rows } = await db.prepare(pick.replace("%X%", "").replace("%J%", "")).all());
    } catch (e2) { return []; }
  }
  return (rows || []).filter((r) => !r.merged_into
    && [r.lead_email, ...list(r.other_emails)].some((a) => inboxKey(a) === key));
}

/* May this account book sessions for this course on the strength of a
   hand-recorded payment? */
export async function recordedEnrolment(db, email, courseId) {
  const rows = await recordedCourses(db, email);
  return rows.some((r) => r.course_id === courseId && BOOKABLE.has(r.status));
}
