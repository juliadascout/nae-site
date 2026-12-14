/* NAE weekly ROI sheet: the script inside the Google Sheet.

   Every Monday at about 7 am (Toronto) it adds last week's row:
     - leads, enrolments, revenue and classes from the NAE website
       (https://beautycourse.ca/api/roi/weekly, nae-site worker/roi.js)
     - visitors from Google Analytics (beautycourse.ca and naeinc.ca)
     - Meta ad spend from the Meta Marketing API, if a token is set;
       otherwise whatever Isha typed in the "Ad spend" tab.

   Nothing here is personal data: the website only ever sends counts.

   Setup (once), in the sheet: Extensions > Apps Script, paste this file and
   appsscript.json (Project Settings > Show "appsscript.json"), save, reload
   the sheet, then ROI > Set secrets and ROI > Turn on the Monday update.
   docs/roi-sheet/README.md in nae-site has the steps with pictures-free detail. */

var TABS = { weekly: "Weekly", channels: "Channels", classes: "Classes", spend: "Ad spend", settings: "Settings" };

function onOpen() {
  SpreadsheetApp.getUi().createMenu("ROI")
    .addItem("Update now", "updateNow")
    .addItem("Rebuild every week from the start", "rebuildAll")
    .addSeparator()
    .addItem("Set secrets (website key, Meta token)", "setSecrets")
    .addItem("Turn on the Monday update", "turnOnWeekly")
    .addToUi();
}

/* ------------------------------------------------------------- settings */
function settings_() {
  var rows = sheet_(TABS.settings).getDataRange().getValues(), s = {};
  rows.forEach(function (r) { if (r[0]) s[String(r[0]).trim()] = r[1]; });
  return {
    feed: String(s["Website feed"] || "https://beautycourse.ca/api/roi/weekly"),
    start: ymd_(s["First week"] || "2026-11-23"),
    ga4Site: String(s["GA4 property, beautycourse.ca"] || "").replace(/\D/g, ""),
    ga4Old: String(s["GA4 property, naeinc.ca"] || "").replace(/\D/g, ""),
    metaAccount: String(s["Meta ad account"] || "").replace(/\D/g, ""),
    metaVersion: String(s["Meta API version"] || "v26.0")
  };
}
function secret_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ""; }

function setSecrets() {
  var ui = SpreadsheetApp.getUi(), props = PropertiesService.getScriptProperties();
  var a = ui.prompt("Website key", "The ROI_TOKEN set on the nae-site Worker. Leave empty to keep the current one.", ui.ButtonSet.OK_CANCEL);
  if (a.getSelectedButton() !== ui.Button.OK) return;
  if (a.getResponseText().trim()) props.setProperty("ROI_TOKEN", a.getResponseText().trim());
  var b = ui.prompt("Meta token (optional)", "A Meta system-user token with ads_read on the ad account. Leave empty to keep the current one, or type NONE to remove it and use the Ad spend tab.", ui.ButtonSet.OK_CANCEL);
  if (b.getSelectedButton() !== ui.Button.OK) return;
  var t = b.getResponseText().trim();
  if (t === "NONE") props.deleteProperty("META_TOKEN"); else if (t) props.setProperty("META_TOKEN", t);
  ui.alert("Saved. Secrets stay in the script, not in the sheet.");
}

function turnOnWeekly() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === "updateNow") ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("updateNow").timeBased().onWeekDay(ScriptApp.WeekDay.MONDAY).atHour(7).inTimezone("America/Toronto").create();
  SpreadsheetApp.getUi().alert("The sheet will add last week's row every Monday at about 7 am.");
}

/* --------------------------------------------------------------- update */
function updateNow() { run_(false); }
function rebuildAll() { run_(true); }

function run_(all) {
  var cfg = settings_(), weekly = sheet_(TABS.weekly);
  var thisMonday = mondayOf_(new Date());
  var from = cfg.start;
  if (!all) {
    var last = weekly.getLastRow() > 1 ? ymd_(weekly.getRange(weekly.getLastRow(), 1).getValue()) : null;
    if (last) from = addDays_(last, 7);
  }
  if (from >= thisMonday) { note_("Up to date: nothing new to add."); return; }

  var data = feed_(cfg, from, thisMonday);
  data.weeks.forEach(function (w) {
    var end = addDays_(w.week, 6);
    w.ga = {
      site: ga4_(cfg.ga4Site, w.week, end, false),
      old: ga4_(cfg.ga4Old, w.week, end, false),
      paidSocial: ga4_(cfg.ga4Site, w.week, end, true)
    };
    var meta = metaSpend_(cfg, w.week, end);
    if (meta !== null) setSpend_(w.week, "Meta", meta);
    else ensureSpendRow_(w.week);
    writeWeek_(w, data.channels);
  });
  writeClasses_(data.classes, from, all);
  note_("Updated " + new Date().toLocaleString("en-CA", { timeZone: "America/Toronto" }) +
        (data.missing && data.missing.length ? ". Could not read: " + data.missing.join(", ") : "") + ".");
}

function feed_(cfg, from, to) {
  var token = secret_("ROI_TOKEN");
  if (!token) throw new Error("No website key yet: ROI > Set secrets.");
  var r = UrlFetchApp.fetch(cfg.feed + "?from=" + from + "&to=" + to, {
    headers: { Authorization: "Bearer " + token }, muteHttpExceptions: true
  });
  if (r.getResponseCode() !== 200) throw new Error("The website said " + r.getResponseCode() + ": " + r.getContentText().slice(0, 200));
  return JSON.parse(r.getContentText());
}

/* Visitors (active users) for a week, or sessions from Paid Social. Empty
   when the property id is not set or this account cannot read it. */
function ga4_(property, start, end, paidSocial) {
  if (!property) return "";
  try {
    var req = { dateRanges: [{ startDate: start, endDate: end }], metrics: [{ name: paidSocial ? "sessions" : "activeUsers" }] };
    if (paidSocial) req.dimensionFilter = { filter: { fieldName: "sessionDefaultChannelGroup", stringFilter: { value: "Paid Social" } } };
    var res = AnalyticsData.Properties.runReport(req, "properties/" + property);
    return res.rows && res.rows.length ? Number(res.rows[0].metricValues[0].value) : 0;
  } catch (e) {
    console.error("GA4 " + property + ": " + e.message);
    return "";
  }
}

/* Meta spend for a week, in the ad account's currency, or null when no token. */
function metaSpend_(cfg, start, end) {
  var token = secret_("META_TOKEN");
  if (!token || !cfg.metaAccount) return null;
  var url = "https://graph.facebook.com/" + cfg.metaVersion + "/act_" + cfg.metaAccount + "/insights" +
    "?fields=spend&level=account&time_range=" + encodeURIComponent(JSON.stringify({ since: start, until: end })) +
    "&access_token=" + encodeURIComponent(token);
  var r = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) { console.error("Meta: " + r.getContentText().slice(0, 300)); return null; }
  var d = JSON.parse(r.getContentText()).data || [];
  return d.length ? Number(d[0].spend) || 0 : 0;
}

/* ------------------------------------------------------------- writing */
var WEEKLY_FEED_COLS = 23; // columns A..W, see header in the sheet

function writeWeek_(w, channels) {
  var sh = sheet_(TABS.weekly), row = findRow_(sh, w.week);
  var r = row;
  var e = w.enrolments, o = w.otherPayments, c = w.classes;
  var values = [[
    dateOf_(w.week),
    '=IFERROR(SUMIFS(\'Ad spend\'!B:B,\'Ad spend\'!A:A,A' + r + '),0)',
    '=IFERROR(SUMIFS(\'Ad spend\'!C:C,\'Ad spend\'!A:A,A' + r + '),0)',
    '=IFERROR(SUMIFS(\'Ad spend\'!D:D,\'Ad spend\'!A:A,A' + r + '),0)',
    '=SUM(B' + r + ':D' + r + ')',
    w.ga.site, w.ga.old, w.ga.paidSocial,
    w.leads.total, w.leads.by.meta_ads,
    e.total, e.by.meta_ads, o.count,
    e.revenue, e.revenueBy.meta_ads, o.amount, '=N' + r + '+P' + r, e.refunded,
    c.run, c.students, '=IF(S' + r + '>0,T' + r + '/S' + r + ',"")',
    '=IF(I' + r + '>0,E' + r + '/I' + r + ',"")',
    '=IF(L' + r + '>0,B' + r + '/L' + r + ',IF(B' + r + '>0,"no sales yet",""))'
  ]];
  sh.getRange(r, 1, 1, values[0].length).setValues(values);
  sh.getRange(r, 24).setFormula('=IF(B' + r + '>0,O' + r + '/B' + r + ',"")');

  var ch = sheet_(TABS.channels), cr = findRow_(ch, w.week), keys = Object.keys(channels);
  var line = [dateOf_(w.week)];
  keys.forEach(function (k) { line.push(w.leads.by[k] || 0); });
  keys.forEach(function (k) { line.push(e.by[k] || 0); });
  keys.forEach(function (k) { line.push(e.revenueBy[k] || 0); });
  ch.getRange(cr, 1, 1, line.length).setValues([line]);
}

function writeClasses_(list, from, all) {
  var sh = sheet_(TABS.classes);
  if (all && sh.getLastRow() > 1) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
  var rows = list.map(function (k) { return [dateOf_(k.week), dateOf_(k.date), k.time, k.course, k.location, k.instructor, k.students]; });
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function ensureSpendRow_(week) {
  var sh = sheet_(TABS.spend);
  findRow_(sh, week);
}
function setSpend_(week, column, value) {
  var sh = sheet_(TABS.spend), r = findRow_(sh, week);
  var col = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].indexOf(column) + 1;
  if (col > 0) sh.getRange(r, col).setValue(value);
}

/* The row for a week in a tab whose column A is the week: found, or added. */
function findRow_(sh, week) {
  var n = sh.getLastRow();
  if (n > 1) {
    var keys = sh.getRange(2, 1, n - 1, 1).getValues();
    for (var i = 0; i < keys.length; i++) if (keys[i][0] && ymd_(keys[i][0]) === week) return i + 2;
  }
  sh.getRange(n + 1, 1).setValue(dateOf_(week));
  return n + 1;
}

function note_(text) { sheet_(TABS.settings).getRange("B1").setValue(text); }

/* ---------------------------------------------------------------- dates */
function sheet_(name) {
  var sh = SpreadsheetApp.getActive().getSheetByName(name);
  if (!sh) throw new Error('The "' + name + '" tab is missing.');
  return sh;
}
function ymd_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, "America/Toronto", "yyyy-MM-dd");
  return String(v).slice(0, 10);
}
function dateOf_(day) { var p = day.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]); }
function addDays_(day, n) { var d = dateOf_(day); d.setDate(d.getDate() + n); return ymd_(d); }
function mondayOf_(d) {
  var day = ymd_(d), dow = dateOf_(day).getDay();
  return addDays_(day, -((dow + 6) % 7));
}
