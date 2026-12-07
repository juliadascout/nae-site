/* Black Friday 2026: five dated workshops at a fixed price, at Richmond Hill
   or St. Catharines (content/black-friday.json; the build copies the offers
   into prices.json, so the price is decided here, never by the page).

   An offer is checked out like a course (stripe.js createSession) with three
   differences: the price is the offer's, no promotion code can be added
   (BF20 is "not applicable on the above packages", Vagisha 24 Nov), and the
   session carries the workshop, so a paid one books the student into it
   (booking.js recordWorkshop) and the confirmation says when it is.

   After the sale ends (prices.blackFriday.ends) no offer can be bought and
   /black-friday/ sends people to the courses page (index.js).

   The same machinery sells the prescheduled workshops on /classes/
   (prices.workshops, from content/classes.json): one studio each, Kalleigh's
   promo price, each on sale until it starts (its own "ends"), and a class
   that runs over several days (endDate) is booked on each of them. */

const TAX_PERCENT = 13;
const money = (n) => (Math.round(n * 100) / 100).toFixed(2);

export const BF_PATH = "/black-friday/";
export const CLASSES_PATH = "/classes/";

export function saleOpen(catalogue, now = Date.now()) {
  const bf = catalogue && catalogue.blackFriday;
  return !!(bf && bf.ends && now < Date.parse(bf.ends));
}

export function findOffer(catalogue, id) {
  const bf = catalogue && catalogue.blackFriday;
  return (bf && (bf.offers || []).find((o) => o.id === id))
    || ((catalogue && catalogue.workshops) || []).find((o) => o.id === id) || null;
}

/* A class from /classes/ (it carries its own deadline), not a Black Friday one. */
export const isClassOffer = (o) => !!(o && o.ends);

/* Where the buyer comes back to after Stripe. */
export const offerPath = (o) => (isClassOffer(o) ? CLASSES_PATH : BF_PATH);

function offerOpen(catalogue, o, now) {
  return isClassOffer(o) ? now < Date.parse(o.ends) : saleOpen(catalogue, now);
}

/* Each day of a workshop, as Ontario wall-clock { start, end }. */
export function workshopDays(o) {
  const days = [];
  const last = o.endDate || o.date;
  for (let d = new Date(`${o.date}T12:00:00Z`); d.toISOString().slice(0, 10) <= last && days.length < 31; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.toISOString().slice(0, 10);
    days.push({ start: `${day}T${o.start}`, end: `${day}T${o.end}` });
  }
  return days;
}

/* "Tuesday, December 8, 10:00 am to 2:00 pm" from Ontario wall-clock parts. */
const clock = (hm) => { const h = +hm.slice(0, 2); return `${h % 12 || 12}:${hm.slice(3, 5)} ${h < 12 ? "am" : "pm"}`; };
export function whenText(o) {
  const fmt = (d, opts) => new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", ...opts }).format(new Date(`${d}T12:00:00Z`));
  if (o.endDate && o.endDate !== o.date) {
    return `${fmt(o.date, { month: "long", day: "numeric" })} to ${fmt(o.endDate, { month: "long", day: "numeric" })}, `
      + `${clock(o.start)} to ${clock(o.end)} each day`;
  }
  return `${fmt(o.date, { weekday: "long", month: "long", day: "numeric" })}, ${clock(o.start)} to ${clock(o.end)}`;
}

/* The quote for an offer, in the shape index.js quote() returns, plus what
   the session and the webhook need. ignoreEnd: the webhook checks a sale made
   before the deadline, which may arrive after it. */
export function offerQuote(catalogue, id, locationId, withKit, { now = Date.now(), ignoreEnd = false } = {}) {
  const o = findOffer(catalogue, id);
  if (!o) return { error: "Unknown offer" };
  /* Hidden or removed in the apps (workshops.js): kept only so a payment
     made before the change can still be finished. */
  if (!ignoreEnd && o.closed) return { error: "This prescheduled workshop is no longer on sale", status: 410 };
  if (!ignoreEnd && !offerOpen(catalogue, o, now)) return { error: "This prescheduled workshop is no longer on sale", status: 410 };
  const c = (catalogue.courses || {})[o.courseId];
  if (!c) return { error: "Unknown course" };
  if (!(o.locations || []).includes(locationId)) {
    return { error: isClassOffer(o) ? "That workshop is not at that studio" : "Choose Richmond Hill or St. Catharines" };
  }
  const studio = ((catalogue.studios || {})[locationId] || {}).name || "";
  /* A pop-up names the instructor's salon (workshops.js POPUPS). */
  const where = o.venue ? `pop-up at ${o.venue}, ${studio}` : studio;
  const label = `${o.title} workshop: ${whenText(o)}, ${where}`;
  const days = workshopDays(o);
  const items = [{
    name: label.slice(0, 127), quantity: "1", category: "DIGITAL_GOODS",
    unit_amount: { currency_code: catalogue.currency, value: money(o.price) },
  }];
  if (withKit && o.kit !== false && c.hasKit && c.kitCost > 0) {
    items.push({
      name: `${c.name} — kit`.slice(0, 127), quantity: "1", category: "PHYSICAL_GOODS",
      unit_amount: { currency_code: catalogue.currency, value: money(c.kitCost) },
    });
  }
  const subtotal = items.reduce((s, i) => s + Number(i.unit_amount.value), 0);
  const tax = Math.round(subtotal * TAX_PERCENT) / 100;
  return {
    course: c, offer: o, courseId: o.courseId, locationId, label, studio,
    startsAt: days[0].start, endsAt: days[0].end, days,
    items,
    amount: {
      currency_code: catalogue.currency,
      value: money(subtotal + tax),
      breakdown: {
        item_total: { currency_code: catalogue.currency, value: money(subtotal) },
        tax_total: { currency_code: catalogue.currency, value: money(tax) },
      },
    },
  };
}
