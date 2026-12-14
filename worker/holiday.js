/* 12 days of Christmas (content/holiday.json, copied into prices.holiday by
   the build). Days 2 to 11 are the dated prescheduled workshops (blackfriday.js
   offers); this prices the two deals that are not tied to a date: an amount
   off every course (Day 1) and a set price for one course (Day 12).

   Only the course fee: never the kit. Deals never stack: the cheapest single
   price wins, and index.js quote() weighs it against the multi-course
   discount. The window is starts <= now < ends; the webhook passes the time
   the session was made, so a sale started just before the end still checks.

   A deal may carry a label (the December Holiday Sale) and no day: it is
   priced the same way, and named by its label rather than its day. */

export const dealTag = (d) => (d && d.label) || `12 days of Christmas, Day ${d && d.day}`;

export function holidayDeal(catalogue, courseId, now = Date.now()) {
  const c = ((catalogue && catalogue.courses) || {})[courseId];
  const deals = ((catalogue && catalogue.holiday) || {}).deals || [];
  if (!c) return null;
  let best = null;
  for (const d of deals) {
    if (!(now >= Date.parse(d.starts) && now < Date.parse(d.ends))) continue;
    let price = null;
    if (d.courseId) { if (d.courseId === courseId && d.price > 0) price = d.price; }
    else if (d.off > 0) price = Math.max(0, c.price - d.off);
    if (price == null || !(price < c.price)) continue;
    if (!best || price < best.price) {
      best = { id: d.id, day: d.day, label: d.label || "", title: d.title, price, regular: c.price, saved: c.price - price, endsText: d.endsText || "" };
    }
  }
  return best;
}
