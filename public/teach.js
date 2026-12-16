/* The instructor application (/careers/apply/ and /careers/apply/indeed/).

   Sends the application to the Worker (worker/instructors.js), which keeps
   it and has every administrator and the applicant emailed.

   The answers are kept on this device as they are given (localStorage, this
   browser only), so a long course list is not lost to a closed tab, and
   cleared once the application is sent. */
(function () {
  var BASE = (function () {
    var src = document.currentScript && document.currentScript.src;
    try { return src ? new URL(src).pathname.replace(/\/teach\.js$/, "") : ""; }
    catch (e) { return ""; }
  })();
  var KEEP = "nae-teach-draft";

  var root = document.getElementById("apply");
  var form = root && root.querySelector('[data-form="teach"]');
  if (!form) return;
  var msg = root.querySelector("[data-msg]");
  var button = form.querySelector('button[type="submit"]');
  var $ = function (id) { return document.getElementById("tch-" + id); };
  var opened = Date.now();

  var SOURCE = root.getAttribute("data-source") === "indeed" ? "indeed" : "site";
  var KEEP_AS = KEEP + "-" + SOURCE;
  var TEXT = ["role", "name", "email", "phone", "street", "city", "province", "postal", "trained", "years", "taught",
              "taughtWhere", "hours", "notice", "unavailable", "salonCity", "rate", "maps", "social"]
             .concat(SOURCE === "site" ? ["link"] : []);
  var ONE = ["diploma", "clients", "blocks", "contractor", "format", "noncompete",
             "space", "phu", "insurance", "stations", "facilities"];
  /* Roles taught in the applicant's own salon: salon questions instead of studios. */
  var SALON_ROLES = (root.getAttribute("data-salon-roles") || "").split(",").filter(Boolean);
  function salonRole() { return SALON_ROLES.indexOf($("role").value) !== -1; }

  function one(name) {
    var b = form.querySelector('input[name="' + name + '"]:checked');
    return b ? b.value : "";
  }
  function many(name) {
    return Array.prototype.map.call(form.querySelectorAll('input[name="' + name + '"]:checked'), function (b) { return b.value; });
  }
  function courses() {
    var out = {};
    Array.prototype.forEach.call(form.querySelectorAll('input[type="radio"][name^="c-"]:checked'), function (b) {
      if (b.value !== "no") out[b.name.slice(2)] = b.value;
    });
    return out;
  }
  function setRadio(name, value) {
    var b = form.querySelector('input[name="' + name + '"][value="' + String(value).replace(/["\\]/g, "") + '"]');
    if (b) b.checked = true;
  }

  /* ---- the draft, on this device only ---- */
  function save() {
    try {
      var d = { courses: courses(), studios: many("studios") };
      TEXT.forEach(function (k) { d[k] = $(k).value; });
      ONE.forEach(function (k) { d[k] = one(k); });
      if ($("resumeByEmail")) d.resumeByEmail = $("resumeByEmail").checked;
      d.marketing = $("marketing").checked;
      localStorage.setItem(KEEP_AS, JSON.stringify(d));
    } catch (e) { /* private window or storage off: nothing kept, nothing lost */ }
  }
  function restore() {
    try {
      var d = JSON.parse(localStorage.getItem(KEEP_AS) || "null");
      if (!d) return;
      TEXT.forEach(function (k) { if (typeof d[k] === "string" && !$(k).value) $(k).value = d[k]; });
      ONE.forEach(function (k) { if (d[k]) setRadio(k, d[k]); });
      (d.studios || []).forEach(function (v) {
        var b = form.querySelector('input[name="studios"][value="' + String(v).replace(/[^a-z0-9-]/gi, "") + '"]');
        if (b) b.checked = true;
      });
      Object.keys(d.courses || {}).forEach(function (id) { setRadio("c-" + id.replace(/[^a-z0-9-]/gi, ""), d.courses[id]); });
      if ($("resumeByEmail") && d.resumeByEmail === true) $("resumeByEmail").checked = true;
      if (d.marketing === true) $("marketing").checked = true;
    } catch (e) { /* a broken draft is ignored */ }
  }
  restore();
  /* From a posting's Apply button (?role=) or an Indeed message (?name=). */
  var q = new URLSearchParams(location.search);
  if (q.get("role") && !$("role").value) {
    var opt = $("role").querySelector('option[value="' + q.get("role").replace(/[^a-z0-9-]/gi, "") + '"]');
    if (opt) $("role").value = opt.value;
  }
  if (q.get("name") && !$("name").value) $("name").value = q.get("name").slice(0, 120);
  var salonBox = form.querySelector("[data-if-salon]"), studioBox = form.querySelector("[data-if-studios]");
  function showSalon() { var s = salonRole(); salonBox.hidden = !s; studioBox.hidden = s; }
  $("role").addEventListener("change", showSalon);
  showSalon();
  /* Where they taught is asked only of those who have. */
  var taughtBox = form.querySelector("[data-if-taught]");
  function showTaught() { taughtBox.hidden = !$("taught").value || $("taught").value === "No, not yet"; }
  $("taught").addEventListener("change", showTaught);
  showTaught();
  var timer;
  form.addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(save, 400); });
  form.addEventListener("change", save);

  function say(text, kind) {
    msg.textContent = text;
    msg.setAttribute("data-kind", kind || "error");
    msg.setAttribute("role", (kind || "error") === "error" ? "alert" : "status");
    msg.hidden = !text;
    if (text) msg.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function flag(id) {
    Array.prototype.forEach.call(form.querySelectorAll('[aria-invalid="true"]'), function (el) { el.removeAttribute("aria-invalid"); });
    var el = id && $(id);
    if (!el) return;
    el.setAttribute("aria-invalid", "true");
    var focus = el.matches("fieldset, h2") ? el.querySelector("input") || el : el;
    try { focus.focus({ preventScroll: true }); } catch (e) { focus.focus(); }
  }

  form.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var a = { website: $("website").value, elapsed: Date.now() - opened, courses: courses(), studios: many("studios"),
              source: SOURCE, resumeByEmail: !!($("resumeByEmail") && $("resumeByEmail").checked),
              marketing: $("marketing").checked };
    TEXT.forEach(function (k) { a[k] = $(k).value.trim(); });
    ONE.forEach(function (k) { a[k] = one(k); });

    var need = [["role", "Please choose the role you are applying for."],
                ["name", "Please tell us your full name."],
                ["email", "Please enter your email address."],
                ["phone", "Please enter your phone number."],
                ["street", "Please enter your street address."],
                ["city", "Please enter your city."],
                ["province", "Please choose your province."],
                ["postal", "Please enter your postal code."],
                ["diploma", "Please say whether you have completed a college program in esthetics or cosmetology."],
                ["trained", "Please tell us what you completed, and when."],
                ["years", "Please choose how long you have worked in beauty."],
                ["taught", "Please say whether you have taught before."],
                ["clients", "Please say whether you have worked on at least 30 clients."]];
    for (var i = 0; i < need.length; i++) {
      if (!a[need[i][0]]) { flag(need[i][0]); return say(need[i][1]); }
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email)) { flag("email"); return say("Please check your email address: we contact you there."); }
    if (!/^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/.test(a.postal)) { flag("postal"); return say("Please check your postal code, for example A1A 1A1."); }
    if (a.taught !== "No, not yet" && !a.taughtWhere) { flag("taughtWhere"); return say("Please tell us where you have taught, and for how long."); }
    if (!Object.keys(a.courses).length) { flag("courses"); return say("Please mark at least one course you can teach, or would like to."); }
    var place = salonRole()
      ? [["salonCity", "Please tell us which city or town your salon is in."],
         ["rate", "Please tell us your desired rate of pay per hour."],
         ["maps", "Please add your salon's Google Maps link."],
         ["social", "Please add your salon's social handle, or write none."],
         ["space", "Please say what kind of space your salon is."],
         ["phu", "Please answer the question about Public Health registration."],
         ["insurance", "Please answer the question about insurance."],
         ["stations", "Please say whether you have at least 2 beds or stations."],
         ["facilities", "Please answer the question about the washroom and parking."]]
      : [["studios", "Please choose at least one studio you could teach at."]];
    var rest = place.concat([
                ["hours", "Please choose how many hours a week you could teach."],
                ["notice", "Please choose how much notice you need for class dates."],
                ["unavailable", "Please tell us the days or times you can't teach, or write none."],
                ["blocks", "Please say whether full-day blocks work for you."],
                ["contractor", "Please answer the question about contract work."],
                ["format", "Please answer the question about how teaching works."],
                ["noncompete", "Please answer the question about your current employer."]]);
    for (var j = 0; j < rest.length; j++) {
      var v = a[rest[j][0]];
      if (!v || (Array.isArray(v) && !v.length)) { flag(rest[j][0]); return say(rest[j][1]); }
    }
    if (SOURCE === "site" && !a.link && !a.resumeByEmail) { flag("link"); return say("Please add a link to your resume, or tick the box to send it by email."); }
    flag(null);

    button.disabled = true;
    button.textContent = "Sending…";
    say("");
    fetch(BASE + "/api/instructor-application", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(a),
    })
      .then(function (r) {
        return r.json().then(function (j) { return { ok: r.ok, status: r.status, j: j }; },
                             function () { return { ok: false, status: r.status, j: {} }; });
      })
      .then(function (res) {
        button.disabled = false;
        button.textContent = "Send my application";
        if (!res.ok) {
          if (res.j.field) flag(res.j.field);
          say(res.j.error || ("Something went wrong on our side (error " + res.status + "). Your answers are still here: please try again, or email us."));
          return;
        }
        try { localStorage.removeItem(KEEP_AS); } catch (e) { /* nothing kept */ }
        form.hidden = true;
        say("Thank you! Your application has been sent. We have emailed a receipt to " + a.email +
            (a.resumeByEmail ? ". Please reply to it with your resume attached." : "."), "done");
        var next = document.querySelector("[data-next]");
        if (next) next.hidden = false;
        /* The booking link only comes back for an application that earned it. */
        var book = document.querySelector("[data-book]");
        if (book && /^https:\/\//.test(res.j.booking || "")) {
          book.querySelector("a").href = res.j.booking;
          book.hidden = false;
        }
      })
      .catch(function () {
        button.disabled = false;
        button.textContent = "Send my application";
        say("We could not reach the website just now. Your answers are still here: please try again in a moment.");
      });
  });
})();
