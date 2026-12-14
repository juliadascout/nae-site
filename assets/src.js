/* Where this visitor came from, kept so a question or a payment can say so.

   The weekly ROI sheet counts leads and sales by channel (Meta ads, Instagram,
   Google, a friend...). Nothing else records where somebody arrived from, so
   this keeps two things in the browser, for 90 days:
     f     the first time they arrived from somewhere
     last  the latest time they arrived from somewhere
   "Somewhere" is an ad link's tags (utm_source, utm_medium, utm_campaign), a
   Facebook or Google click id, or another website that linked here. Moving
   between this site's own pages, or coming back from Stripe or a sign-in, is
   not a new arrival.

   It goes nowhere by itself: the forms and checkout send it along with what
   the person typed (window.naeSource), and the Worker turns it into a channel
   (worker/channel.js). No cookie, nothing personal, nothing sent to anyone. */
(function () {
  var KEY = "nae_src", DAYS = 90;
  var SELF = /(^|\.)(beautycourse\.ca|glamsquad\.ca|stripe\.com|accounts\.google\.com|paypal\.com)$/;

  function host(u) {
    try { return new URL(u).hostname.replace(/^www\./, "").toLowerCase(); } catch (e) { return ""; }
  }
  function read() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY) || "null");
      if (v && v.exp && v.exp > Date.now()) return v;
    } catch (e) { /* storage off or garbled: start again */ }
    return null;
  }
  function touch() {
    var p = new URLSearchParams(location.search), t = {};
    var tags = { s: "utm_source", m: "utm_medium", c: "utm_campaign" };
    for (var k in tags) { var v = p.get(tags[k]); if (v) t[k] = v.slice(0, 60); }
    if (p.get("fbclid")) t.fb = 1;
    if (p.get("gclid") || p.get("gbraid") || p.get("wbraid")) t.g = 1;
    var r = host(document.referrer);
    if (r && r !== location.hostname.replace(/^www\./, "") && !SELF.test(r)) t.r = r.slice(0, 60);
    if (!(t.s || t.m || t.fb || t.g || t.r)) return null;
    t.l = location.pathname.slice(0, 80);
    t.at = new Date().toISOString().slice(0, 10);
    return t;
  }

  var saved = read(), now = touch();
  if (now) {
    saved = { f: saved ? saved.f : now, last: now, exp: Date.now() + DAYS * 864e5 };
    try { localStorage.setItem(KEY, JSON.stringify(saved)); } catch (e) { /* kept for this page only */ }
  }
  window.naeSource = function () { return saved ? { f: saved.f, last: saved.last } : null; };
})();
