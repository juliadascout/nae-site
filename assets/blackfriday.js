/* Prescheduled workshops (/classes/ and the regional pages, worker/blackfriday.js).

   "Reserve My Spot" sends the workshop, the studio, the kit choice and the
   buyer's email to the checkout; the Worker decides the price and opens
   Stripe's page. The email is asked for here first, as on the course pages
   (checkout.js), so a reservation that is never paid still leaves somebody
   staff can follow up (worker/stripe.js noteLead). Back from
   Stripe (?paid=...), the page says what happened, and a paid workshop is
   counted once in analytics. The booking and the email come from Stripe's
   signed webhook, never from this page. */
(function () {
  var root = document.getElementById("bf");
  if (!root) return;
  var msg = root.querySelector("[data-msg]");

  function say(text, kind) {
    msg.textContent = text || ""; msg.hidden = !text;
    msg.setAttribute("data-kind", kind || "error");
    msg.setAttribute("role", (kind || "error") === "error" ? "alert" : "status");
    if (text) msg.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  /* Google Analytics, and Meta when the site carries its pixel. */
  function track(name, params) {
    if (typeof window.gtag === "function") window.gtag("event", name, params || {});
    if (typeof window.naeMeta === "function") window.naeMeta(name, params || {});
  }
  /* The email, once for the page, above the workshops. It goes on to Stripe so
     the buyer does not type it twice. The pattern is the Worker's own
     (stripe.js buyerEmail): an address it would drop is refused here too. */
  var EMAIL_OK = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
  var cards = root.querySelectorAll("[data-offer]");
  var emailInput = null, newsBox = null;
  if (cards.length) {
    var lab = document.createElement("label");
    lab.className = "co-where bf-email";
    var cap = document.createElement("span");
    cap.textContent = "Your email";
    emailInput = document.createElement("input");
    emailInput.type = "email";
    emailInput.id = "bf-email";
    emailInput.name = "email";
    emailInput.autocomplete = "email";
    emailInput.required = true;
    emailInput.maxLength = 254;
    emailInput.placeholder = "you@example.com";
    lab.appendChild(cap);
    lab.appendChild(emailInput);
    var list = root.querySelector("[data-live-classes]") || cards[0].parentNode;
    list.parentNode.insertBefore(lab, list);
    /* Unticked: ticking it is CASL express consent (see checkout.js). */
    var newsLab = document.createElement("label");
    newsLab.className = "co-news";
    newsBox = document.createElement("input");
    newsBox.type = "checkbox";
    newsBox.id = "bf-news";
    newsBox.name = "news";
    newsLab.appendChild(newsBox);
    newsLab.appendChild(document.createTextNode(" Email me about this course and NAE Inc. news. Unsubscribe anytime."));
    list.parentNode.insertBefore(newsLab, list);
    /* Who they are paying, before Stripe's page on another address (the same
       line as the course pages). */
    var who = document.createElement("p");
    who.className = "co-policy bf-who";
    who.textContent = "You're booking with National Association of Estheticians Inc., the same school as naeinc.ca. Payment continues on Stripe's secure checkout page.";
    list.parentNode.insertBefore(who, list);
  }
  function cad(v) { return Number(v).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }

  cards.forEach(function (card) {
    var go = card.querySelector("[data-go]");
    go.addEventListener("click", function () {
      var offer = card.getAttribute("data-offer");
      var kit = card.querySelector("[data-kit]");
      var email = emailInput.value.trim();
      if (!EMAIL_OK.test(email) || !emailInput.checkValidity()) {
        say("Please enter your email above, so we can send your booking details.", "error");
        emailInput.focus();
        return;
      }
      var body = { offer: offer, locationId: card.querySelector("[data-studio]").value, withKit: !!(kit && kit.checked),
                  email: email, news: !!(newsBox && newsBox.checked), source: window.naeSource ? window.naeSource() : null };
      go.disabled = true; go.textContent = "Opening checkout…"; say("");
      track("begin_checkout", { items: [{ item_id: offer, item_name: card.querySelector("h2").textContent }] });
      fetch("/api/checkout/session", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }).then(function (r) {
        return r.json().then(function (j) { return { ok: r.ok, j: j }; }, function () { return { ok: false, j: {} }; });
      }).then(function (res) {
        if (res.ok && res.j.url) { location.assign(res.j.url); return; }
        go.disabled = false; go.textContent = "Reserve My Spot";
        say(res.j.error || "Checkout could not open. Please try again, or call us.");
      }).catch(function () {
        go.disabled = false; go.textContent = "Reserve My Spot";
        say("Could not reach the website just now. Please try again.");
      });
    });
  });

  /* While Stripe holds the account (worker/stripe.js accountStatus), the
     checkout says closed and every reservation would be refused. Take the
     reservation controls away instead of letting someone type their email
     and press a button that cannot work, and point at the page's own Book a
     call link. If the answer cannot be read, nothing changes. */
  /* Read now: the address is cleaned below, before this answer arrives. */
  var arrived = new URLSearchParams(location.search);
  var returning = !!(arrived.get("paid") || arrived.get("checkout") === "cancelled");
  if (cards.length) {
    fetch("/api/checkout/config", { cache: "no-store" })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (cfg) {
        if (!cfg || cfg.enabled !== false) return;
        cards.forEach(function (card) {
          card.querySelectorAll("[data-go], [data-kit]").forEach(function (n) {
            var row = n.closest("label") || n;
            row.hidden = true;
            if (n.tagName === "BUTTON") n.disabled = true;
          });
        });
        root.querySelectorAll(".bf-email, .co-news, .bf-who").forEach(function (n) { n.hidden = true; });
        /* Back from Stripe, the page's own line says what happened to that
           payment; it is not replaced. */
        if (returning) return;
        var call = document.querySelector('a[href^="https://calendar.app.google/"]');
        msg.textContent = "Online payment is paused just now. ";
        if (call) {
          var a = document.createElement("a");
          a.href = call.href;
          a.rel = "noopener";
          a.textContent = "You can also book a call and we will invoice you.";
          msg.appendChild(a);
        } else {
          msg.appendChild(document.createTextNode("You can also book a call and we will invoice you."));
        }
        msg.hidden = false;
        msg.setAttribute("data-kind", "info");
        msg.setAttribute("role", "status");
      })
      .catch(function () { /* unknown: leave the page as it is */ });
  }

  /* Back from Stripe. The address is cleaned so a reload does not repeat it. */
  var params = new URLSearchParams(location.search);
  var sid = params.get("paid");
  if (params.get("checkout") === "cancelled") {
    history.replaceState(null, "", location.pathname);
    say("Checkout was cancelled. Your spot is not reserved yet.", "info");
    return;
  }
  if (!sid) return;
  history.replaceState(null, "", location.pathname);
  say("Checking your payment…", "info");
  fetch("/api/checkout/session?id=" + encodeURIComponent(sid), { cache: "no-store" })
    .then(function (r) { return r.json(); })
    .then(function (s) {
      var amt = s.total ? " ($" + cad(s.total) + " " + s.currency + ")" : "";
      if (s.paid) {
        if (s.simulated) {
          say("TEST PURCHASE (no money moved). A student sees: You're booked" + amt + ". Your confirmation and workshop details are on their way by email.", "done");
          return;
        }
        var key = "nae-purchase-" + sid, seen = false;
        try { seen = sessionStorage.getItem(key) === "1"; sessionStorage.setItem(key, "1"); } catch (e) { /* private mode */ }
        if (!seen) track("purchase", { transaction_id: s.reference, value: Number(s.total), currency: s.currency, items: [{ item_id: s.courseId }] });
        say("You're booked" + amt + ". Your confirmation and workshop details are on their way by email. If it isn't in your inbox within 10 minutes, check your junk folder.", "done");
      } else if (s.pending) {
        say("Your bank payment is on its way. We'll email you once it clears and your spot is confirmed.", "info");
      } else {
        say("We couldn't confirm the payment. If you were charged, call " + "289-968-2028" + " and we'll sort it out.");
      }
    })
    .catch(function () { say("We couldn't check the payment just now. Your confirmation email is the record."); });
})();
