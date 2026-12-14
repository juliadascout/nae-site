/* Prescheduled workshops edited in the apps (workshops.js): the built list is
   copied in once and never overwrites an edit; /classes/, checkout and the
   student's picker read the live list; moving a workshop moves its students
   and emails them; instructors can't change anything. Stripe is a stub. */
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { makeDb, SCHEMA } from './d1-shim.mjs';

registerHooks({
  load(url, context, next) {
    if (url.endsWith('.json')) {
      return { format: 'module', source: `export default ${readFileSync(new URL(url), 'utf8')};`, shortCircuit: true };
    }
    return next(url, context);
  },
});
const { default: worker } = await import('../index.js');
const W = await import('../workshops.js');
const { offerQuote } = await import('../blackfriday.js');
const { recordWorkshop } = await import('../booking.js');
const prices = JSON.parse(readFileSync(new URL('../prices.json', import.meta.url), 'utf8'));
const classes = JSON.parse(readFileSync(new URL('../classes.json', import.meta.url), 'utf8'));
const config = JSON.parse(readFileSync(new URL('../booking-config.json', import.meta.url), 'utf8'));
Date.now = () => Date.parse('2026-12-07T12:00:00-05:00');
let pass = 0, fail = 0;
const check = (n, c, d = '') => { c ? (pass++, console.log(`  PASS  ${n}`)) : (fail++, console.log(`  FAIL  ${n}${d ? '  [' + String(d).slice(0, 300) + ']' : ''}`)); };

const calls = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  calls.push({ url: u, method: init.method, body: init.body ? new URLSearchParams(init.body) : null });
  if (u.endsWith('/v1/checkout/sessions')) return new Response(JSON.stringify({ id: 'cs_test_W1', url: 'https://checkout.stripe.com/c/pay/cs_test_W1' }), { status: 200 });
  if (u.includes('/v1/tax_rates/')) return new Response(JSON.stringify({ id: 'txr_test_hst', percentage: 13, inclusive: false, active: true }), { status: 200 });
  throw new Error('unexpected fetch ' + u);
};

const told = [];
const db = makeDb(SCHEMA);
const env = {
  CHECKOUT_ENABLED: 'true', STRIPE_SECRET_KEY: 'sk_test_abc123', STRIPE_WEBHOOK_SECRET: 'whsec_x', STRIPE_HST_RATE: 'txr_test_hst',
  ENROLMENTS: db,
  NOTIFY: { async booking(x) { told.push(x); return { student: 'sent', admins: 1 }; }, async enrolment() { return { admins: 1 }; } },
  ASSETS: { fetch: () => new Response('asset') },
};
const c = { env, config, catalogue: prices, classes, ctx: null };

/* ---- the first copy */
let rows = await W.readWorkshops(db, classes);
check('the built workshops are copied in once, all 15', rows.length === classes.classes.length && rows.length === 15, rows.length);
const live = W.liveCatalogue(prices, rows);
check('the live offers are exactly the built ones (price, studio, deadline)',
  JSON.stringify(live.workshops.map(({ venue, ...o }) => o).sort((a, b) => a.id.localeCompare(b.id))) === JSON.stringify([...prices.workshops].sort((a, b) => a.id.localeCompare(b.id))),
  JSON.stringify(live.workshops[0]) + ' vs ' + JSON.stringify(prices.workshops[0]));

/* The built page's cards and the live ones say the same thing. */
const built = readFileSync(new URL('../../public/classes/index.html', import.meta.url), 'utf8');
const strip = (h) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const between = built.slice(built.indexOf('<div data-live-classes>') + 23);
const builtCards = strip(between.slice(0, between.indexOf('<div class="card bf-code">')));
/* The built page leaves out workshops already over on the day it was built, so
   compare from that day: the earliest end date among its cards (the same set). */
const builtDays = [...between.matchAll(/data-until="(\d{4}-\d{2}-\d{2})"/g)].map((m) => m[1]).sort();
const liveCardsText = strip(W.liveCards(prices, rows, builtDays[0] || '2026-12-07'));
const at = [...liveCardsText].findIndex((ch, i) => ch !== builtCards[i]);
check('/classes/ reads the same, built or live', liveCardsText === builtCards,
  `${at}: live "${liveCardsText.slice(at - 40, at + 60)}" built "${builtCards.slice(at - 40, at + 60)}" ${liveCardsText.length}/${builtCards.length}`);

/* ---- staff edit; a later deploy does not undo it */
const tw = 'cls-2026-12-15-threading-rch';
let r = await W.saveWorkshop(c, { workshop: { id: tw, courseId: 'crs-threading', studio: 'loc-rch', date: '2026-12-16', start: '11:00', end: '15:00', promo: 199 }, actor: 'admin@beautycourse.ca' });
check('staff can move a workshop and change its price', r.ok && r.moved === 0, JSON.stringify(r));
const fresh = makeDb(SCHEMA);
rows = await W.readWorkshops(db, classes);
const k = rows.find((x) => x.id === tw);
check('...it is kept, with who changed it', k.date === '2026-12-16' && k.start === '11:00' && k.promo === 199 && k.updatedBy === 'admin@beautycourse.ca', JSON.stringify(k));
/* A new Worker instance (a deploy) seeds again: a new WeakMap entry is made per db, so simulate with a second read of a new seed. */
const reseed = { classes: classes.classes.map((x) => (x.id === tw ? { ...x, date: '2026-12-15', promo: 250 } : x)) };
await W.readWorkshops(fresh, reseed);
await db.prepare(`INSERT OR IGNORE INTO workshops (id, course_id, date, created_at) VALUES (?, ?, ?, ?)`).bind(tw, 'crs-threading', '2026-12-15', 'x').run();
check('...and the build never overwrites an edit', (await W.readWorkshops(db, reseed)).find((x) => x.id === tw).date === '2026-12-16');

/* ---- checkout charges the edited price */
let res = await worker.fetch(new Request('https://beautycourse.ca/api/checkout/session', { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ offer: tw, locationId: 'loc-rch', withKit: false }) }), env, { waitUntil() {} });
check('checkout goes to Stripe for the edited workshop', res.status === 200, await res.clone().text());
const p = calls.filter((x) => x.url.endsWith('/v1/checkout/sessions')).pop().body;
check('...at the new price', p.get('line_items[0][price_data][unit_amount]') === '19900', p.get('line_items[0][price_data][unit_amount]'));
check('...named with the new date', /December 16, 11:00 am/.test(p.get('line_items[0][price_data][product_data][name]') || ''), p.get('line_items[0][price_data][product_data][name]'));

/* ---- checks */
const bad = async (w, re, n) => { const x = await W.saveWorkshop(c, { workshop: w, actor: 'a' }); check(n, x.status === 400 && re.test(x.error), JSON.stringify(x)); };
await bad({ courseId: 'crs-threading', studio: 'loc-rch', date: '2026-12-20', start: '10:00', end: '14:00', promo: 5000 }, /below the course's regular price/, 'a workshop price at or over the course price is refused');
await bad({ courseId: 'crs-threading', studio: 'loc-rch', date: '2026-12-20', start: '14:00', end: '10:00' }, /after the start/, 'an end before the start is refused');
await bad({ courseId: 'nope', studio: 'loc-rch', date: '2026-12-20' }, /course/, 'an unknown course is refused');
await bad({ courseId: 'crs-threading', studio: 'loc-zzz', date: '2026-12-20' }, /studio/, 'an unknown studio is refused');
r = await W.saveWorkshop(c, { workshop: { courseId: 'crs-threading', studio: 'loc-rch', date: '2026-12-20', start: '10:00', end: '14:00' }, scope: { courseIds: ['crs-threading'], locationIds: ['loc-rch'] } });
check('an instructor cannot change workshops', r.status === 403);
check('...nor remove one', (await W.removeWorkshop(c, { id: tw, scope: { courseIds: [] } })).status === 403);

/* ---- a new pop-up workshop */
r = await W.saveWorkshop(c, { workshop: { courseId: 'crs-threading', studio: 'loc-stc', venue: "Carone's Boutique", date: '2026-12-21', start: '10:00', end: '14:00', promo: 225 }, actor: 'staff@x' });
check('staff can add a workshop', r.ok && /^cls-2026-12-21-/.test(r.workshop.id), JSON.stringify(r));
const popId = r.workshop.id;
rows = await W.readWorkshops(db, classes);
check('...it is on /classes/ as a pop-up at the salon', /Pop-up at Carone&#39;s Boutique, St\. Catharines|Pop-up at Carone's Boutique, St\. Catharines/.test(W.liveCards(prices, rows, '2026-12-07')));
check('...and on sale', !!offerQuote(W.liveCatalogue(prices, rows), popId, 'loc-stc', false).items);
check('...and the checkout line names the salon', /pop-up at Carone's Boutique, St\. Catharines/.test(offerQuote(W.liveCatalogue(prices, rows), popId, 'loc-stc', false).label));
check('...and students can pick it in My courses', W.liveClasses(rows).classes.some((x) => x.id === popId));

/* ---- hidden */
await W.saveWorkshop(c, { workshop: { id: popId, courseId: 'crs-threading', studio: 'loc-stc', venue: "Carone's Boutique", date: '2026-12-21', start: '10:00', end: '14:00', promo: 225, hidden: true }, actor: 'staff@x' });
rows = await W.readWorkshops(db, classes);
check('a hidden workshop leaves /classes/', !W.liveCards(prices, rows, '2026-12-07').includes(popId));
check('...cannot be bought', offerQuote(W.liveCatalogue(prices, rows), popId, 'loc-stc', false).status === 410);
check('...but a payment made before still completes (webhook)', !!offerQuote(W.liveCatalogue(prices, rows), popId, 'loc-stc', false, { ignoreEnd: true }).items);
check('...and students no longer see it in My courses', !W.liveClasses(rows).classes.some((x) => x.id === popId));

/* ---- moving a workshop students paid for */
const nail = 'cls-2026-12-18-grand-master-nail-nf';
for (const who of ['a@x.com', 'b@x.com']) {
  for (const d of ['18', '19', '20']) {
    await recordWorkshop(db, config, { courseId: 'crs-grand-master-nail-technician-acrylic-gel-tips', locationId: 'loc-nf',
      start: `2026-12-${d}T09:00`, end: `2026-12-${d}T17:00`, email: who, name: who[0].toUpperCase(), note: `Prescheduled workshop (${nail})` });
  }
}
let list = await W.listWorkshops(c, {});
check('the apps see how many students are booked', list.workshops.find((x) => x.id === nail).students === 2, JSON.stringify(list.workshops.find((x) => x.id === nail)));
check('...with the courses, studios and pop-up salons to pick from', list.courses.length > 10 && list.studios.some((s) => s.id === 'loc-nf') && list.venues.some((v) => v.venue === 'Royal Elegance Beauty'));
const base = { id: nail, courseId: 'crs-grand-master-nail-technician-acrylic-gel-tips', studio: 'loc-nf', start: '09:00', end: '17:00', promo: 1500 };
r = await W.saveWorkshop(c, { workshop: { ...base, date: '2027-01-08', endDate: '2027-01-09' }, actor: 'a' });
check('with students booked, the number of days cannot change', r.status === 409 && /same number of days/.test(r.error), JSON.stringify(r));
r = await W.saveWorkshop(c, { workshop: { ...base, courseId: 'crs-threading', promo: null, date: '2026-12-18', endDate: '2026-12-20' }, actor: 'a' });
check('...nor the course', r.status === 409);
told.length = 0;
r = await W.saveWorkshop(c, { workshop: { ...base, venue: 'Royal Elegance Beauty', date: '2027-01-08', endDate: '2027-01-10', start: '10:00', end: '18:00' }, actor: 'admin@x' });
check('moving it moves both students', r.ok && r.moved === 2, JSON.stringify(r));
const { results: moved } = await db.prepare("SELECT student_email, starts_at, ends_at FROM class_bookings WHERE note = ? ORDER BY student_email, starts_at").bind(`Prescheduled workshop (${nail})`).all();
check('...every day of it, to the same day of the new dates', moved.map((m) => m.starts_at.slice(5)).join() === '01-08T10:00,01-09T10:00,01-10T10:00,01-08T10:00,01-09T10:00,01-10T10:00', JSON.stringify(moved));
check('...and each student is emailed once, with all three new days and the salon',
  told.length === 2 && told.every((t) => t.kind === 'changed' && t.sessions.length === 3 && /Royal Elegance Beauty/.test(t.workshop)), JSON.stringify(told[0]));
check('removing it is refused while students are booked', (await W.removeWorkshop(c, { id: nail })).status === 409);

/* ---- remove */
r = await W.removeWorkshop(c, { id: popId, actor: 'a' });
check('a workshop nobody booked can be removed', r.ok);
rows = await W.readWorkshops(db, classes);
check('...it is gone from the apps\' list', !(await W.listWorkshops(c, {})).workshops.some((x) => x.id === popId));
const gone = 'cls-2026-12-08-waxing-stc';
await W.removeWorkshop(c, { id: gone, actor: 'a' });
rows = await W.readWorkshops(db, { classes: classes.classes });
check('...and a removed built workshop is not brought back by the next deploy', rows.find((x) => x.id === gone).removed === true);

/* ---- instructors read, without prices */
list = await W.listWorkshops(c, { scope: { courseIds: ['crs-threading'], locationIds: ['loc-stc'] } });
check('an instructor sees only their courses and studios, without prices', list.workshops.length > 0
  && list.workshops.every((x) => x.courseId === 'crs-threading' && x.studio === 'loc-stc' && x.promo === undefined && x.regular === undefined) && !list.courses, JSON.stringify(list).slice(0, 300));

/* ---- no database: the built list, as before */
const off = await W.loadLive({}, prices, classes);
check('without the database the built list is used', off.catalogue === prices && off.classes === classes);
const broken = await W.loadLive({ ENROLMENTS: { prepare() { throw new Error('down'); }, batch() { return Promise.reject(new Error('down')); } } }, prices, classes);
check('...and if it fails, too', broken.catalogue === prices);

/* ---- the regional pages (build.py REGIONS) list the same cards, for their studios only */
check('a regional page is read live', W.isRegionPage('/areas-served/peel/') && W.isRegionPage('/areas-served/niagara')
  && !W.isRegionPage('/areas-served/') && !W.isRegionPage('/areas-served/peel/x/'));
const near = W.liveCards(prices, rows.filter((x) => x.studio === 'loc-rch'), '2026-12-07');
check('...with only the workshops at its studios', near.includes('Richmond Hill') && !near.includes('St. Catharines'));
check('...and its own words when none are booked',
  W.liveCards(prices, [], '2026-12-07', 'No workshops are booked near Mississauga & Brampton right now.').includes('near Mississauga &amp; Brampton'));
const peel = readFileSync(new URL('../../public/areas-served/peel/index.html', import.meta.url), 'utf8');
const niagara = readFileSync(new URL('../../public/areas-served/niagara/index.html', import.meta.url), 'utf8');
check('...the built Niagara page asks for its own studios only', /data-live-classes data-studios="loc-stc,loc-nf"/.test(niagara));
check('...and names no studio or address for Mississauga (Julia, 14 Dec: keep it general)',
  /start with the theory/.test(peel) && !/Mississauga studio/i.test(peel) && !/Reid St/.test(peel));

console.log(`\n  ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
