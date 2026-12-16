/* The instructor application (/teach-with-us/).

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

  var TEXT = ["name", "email", "phone", "trained", "years", "taught", "taughtWhere", "hours", "notice", "unavailable", "link"];
  var ONE = ["diploma", "clients", "blocks", "contractor", "format", "noncompete"];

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
      localStorage.setItem(KEEP, JSON.stringify(d));
    } catch (e) { /* private window or storage off: nothing kept, nothing lost */ }
  }
  function restore() {
    try {
      var d = JSON.parse(localStorage.getItem(KEEP) || "null");
      if (!d) return;
      TEXT.forEach(function (k) { if (typeof d[k] === "string" && !$(k).value) $(k).value = d[k]; });
      ONE.forEach(function (k) { if (d[k]) setRadio(k, d[k]); });
      (d.studios || []).forEach(function (v) {
        var b = form.querySelector('input[name="studios"][value="' + String(v).replace(/[^a-z0-9-]/gi, "") + '"]');
        if (b) b.checked = true;
      });
      Object.keys(d.courses || {}).forEach(function (id) { setRadio("c-" + id.replace(/[^a-z0-9-]/gi, ""), d.courses[id]); });
    } catch (e) { /* a broken draft is ignored */ }
  }
  restore();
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
    var a = { website: $("website").value, elapsed: Date.now() - opened, courses: courses(), studios: many("studios") };
    TEXT.forEach(function (k) { a[k] = $(k).value.trim(); });
    ONE.forEach(function (k) { a[k] = one(k); });

    var need = [["name", "Please tell us your full name."],
                ["email", "Please enter your email address."],
                ["phone", "Please enter your phone number."],
                ["diploma", "Please say whether you have completed a college program in esthetics or cosmetology."],
                ["trained", "Please tell us where you trained and what you finished with."],
                ["years", "Please choose how long you have worked in beauty."],
                ["taught", "Please say whether you have taught before."],
                ["clients", "Please say whether you have worked on at least 30 clients."]];
    for (var i = 0; i < need.length; i++) {
      if (!a[need[i][0]]) { flag(need[i][0]); return say(need[i][1]); }
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a.email)) { flag("email"); return say("Please check your email address: we contact you there."); }
    if (!Object.keys(a.courses).length) { flag("courses"); return say("Please mark at least one course you can teach, or would like to."); }
    var rest = [["studios", "Please choose at least one studio you could teach at."],
                ["hours", "Please choose how many hours a week you could teach."],
                ["notice", "Please choose how much notice you need for class dates."],
                ["blocks", "Please say whether full-day blocks work for you."],
                ["contractor", "Please answer the question about contract work."],
                ["format", "Please answer the question about how teaching works."],
                ["noncompete", "Please answer the question about your current employer."]];
    for (var j = 0; j < rest.length; j++) {
      var v = a[rest[j][0]];
      if (!v || (Array.isArray(v) && !v.length)) { flag(rest[j][0]); return say(rest[j][1]); }
    }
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
        try { localStorage.removeItem(KEEP); } catch (e) { /* nothing kept */ }
        form.hidden = true;
        say("Thank you! Your application has been sent. We have emailed a receipt to " + a.email +
            " and will contact you there about next steps.", "done");
      })
      .catch(function () {
        button.disabled = false;
        button.textContent = "Send my application";
        say("We could not reach the website just now. Your answers are still here: please try again in a moment.");
      });
  });
})();
