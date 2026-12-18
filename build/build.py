#!/usr/bin/env python3
"""Static build for naeinc.ca.

Two kinds of page, and the difference matters:

  GENERATED - home, courses, locations, and the 21 area pages. Their content
    comes from nae-data (course-catalog.json, locations.json). No course name,
    price, kit or address is typed into a template, so the four published price
    lists that currently disagree collapse into one that cannot drift.

  MIGRATED - editorial posts. Content comes from the WordPress export with the
    Visual Composer shell stripped.

Every page passes through compliance.check() before it is written. A page that
trips a BLOCK rule is not written at all - it is quarantined and listed in the
report. The build is the enforcement point.
"""
import os, re, csv, json, html, sys, shutil, glob, datetime
from urllib.parse import quote
sys.path.insert(0, os.path.dirname(__file__))
from compliance import check
from skills import SKILLS, SUBJECTS, ABOUT

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
# Course and location records live in the nae-data repo. Point NAE_DATA at its
# data/ directory, or clone nae-data beside this repo and it is found automatically.
DATA = os.environ.get("NAE_DATA") or os.path.join(os.path.dirname(ROOT), "nae-data", "data")
OUT  = os.environ.get("NAE_OUT")  or os.path.join(ROOT, "public")
if not os.path.isdir(DATA):
    raise SystemExit(f"course/location data not found at {DATA}\n"
                     f"Set NAE_DATA to the nae-data/data directory and re-run.")
E    = lambda s: html.escape(str(s if s is not None else ""), quote=True)

# A course marked archived is no longer offered anywhere. It stays in the shared
# list, so bookings and hours already logged against it still resolve, but the
# website stops publishing it and checkout stops pricing it - the same rule the
# Coordinator already follows.
_ALL_COURSES = json.load(open(f"{DATA}/course-catalog.json"))["courses"]
ARCHIVED = {c["id"]: c["name"] for c in _ALL_COURSES if c.get("archived")}
COURSES  = [c for c in _ALL_COURSES if not c.get("archived")]
LOCS     = json.load(open(f"{DATA}/locations.json"))["locations"]
# Google Analytics 4 measurement id. Not a secret - it is visible in the source
# of every page that carries the tag. It lives here rather than in an
# environment variable because public/ is committed and deployed as-is: an id
# that only existed in one shell would vanish from the next person's rebuild,
# and the site would go quietly dark again. NAE_GA4_ID still overrides it, for
# testing against a separate property.
# "How did you hear about us?" on the Contact form. Keep in step with HEARD in
# worker/channel.js, which also puts it on Stripe's payment page.
HEARD = [("instagram", "Instagram"), ("facebook", "Facebook"), ("tiktok", "TikTok"),
         ("google", "Google search"), ("friend", "A friend or family member"),
         ("salon", "An instructor or salon"), ("indeed", "Indeed or a job site"),
         ("email", "An email from NAE"), ("other", "Somewhere else")]

GA4_ID = os.environ.get("NAE_GA4_ID", "G-T7PT7JBB74").strip()
# Google Tag Manager container (Jules, 10 Nov 2026). It carries its own GA4
# property (G-FVZYNR4LZN at install), separate from GA4_ID above, so the two
# do not double-count. NAE_GTM_ID overrides it; set it empty to leave GTM out.
GTM_ID = os.environ.get("NAE_GTM_ID", "GTM-5KKRMVWX").strip()

# Meta pixel (dataset from Vagisha, 24 Nov 2026). Not a secret: it is in the
# source of every page that carries it. NAE_META_PIXEL overrides it; set it
# empty to leave the pixel out.
META_PIXEL_ID = os.environ.get("NAE_META_PIXEL", "467950154719847").strip()

SITE = {"legal":"National Association of Estheticians Inc.","short":"NAE",
        "phone":"289-968-2028","email":"hello@naeinc.ca","domain":"https://beautycourse.ca",
        # Kalleigh's Google Calendar appointment schedule (a phone call with
        # her). Every booking link on the site points here. It replaced Setmore
        # on 29 Oct 2026: NAE is on Google Workspace now, so the schedule sits
        # on the calendar Kalleigh actually uses and blocks against her real
        # commitments - the reason the free Google schedule was dropped for
        # Setmore in September no longer holds. If the link changes, assets/
        # events.js counts clicks by host, so a new Google link still counts.
        # To split booking by course or by studio later, make this a dict keyed
        # by course or location id; every page reads it from here, so nothing
        # else has to change.
        "booking":"https://calendar.app.google/LCuCVyxqmcADXTeH6",
        # NAE's own social profiles, as naeinc.ca links them (checked 15 Dec 2026).
        # Shown at the foot of every page and listed as sameAs in the
        # organisation's structured data.
        "social":[("Instagram","https://www.instagram.com/naeinc.ca/"),
                  ("Facebook","https://www.facebook.com/naeinc.ca/"),
                  ("LinkedIn","https://ca.linkedin.com/company/national-association-of-estheticians")],
        # Which studio's address is the mailing address at the foot of a
        # student's enrolment email: Canadian anti-spam law (CASL) wants one on
        # any business email, and the buyer's record of an online purchase
        # should say where the seller is. Read from the studio list, so it is
        # never typed twice. St. Catharines until Julia or Kalleigh confirms it
        # or names another; to be settled before checkout takes real money.
        "mailingStudio":"loc-stc",
        # The old WordPress site, while it is still up somewhere else. Kalleigh's
        # decision on 9 Oct 2026 (option E) puts this site on a new domain of its own
        # and keeps WordPress at naeinc.ca for now; on 22 Oct she named the domain:
        # beautycourse.ca, with naeinc.ca's Register and Book buttons sending people here. While both are up, set this to
        # "https://naeinc.ca" (and "domain" above to the new one): every page this site
        # copied from WordPress then names the original as the page to rank
        # (rel=canonical), stays out of this site's sitemap, and the journal's listing
        # pages are kept out of search. Two sites with the same words compete, and the
        # older one wins; this way they do not compete at all, and this site ranks for
        # what only it has - the courses, prices, studios and checkout. The day
        # naeinc.ca is redirected here, set it back to None and rebuild.
        "legacy":"https://naeinc.ca"}

# Where the site sits on its domain. Empty is the root (naeinc.ca/); NAE_BASE=/beauty-school
# builds it for a subfolder instead. This is the one place that is decided: every
# internal link, image, stylesheet, canonical address, sitemap entry and structured-data
# URL follows it, so going live at the root, in a subfolder, or in a subfolder first and
# the root later is a rebuild rather than a rewrite.
BASE = (os.environ.get("NAE_BASE") or "").strip().rstrip("/")
if BASE and not re.fullmatch(r"(/[a-z0-9][a-z0-9-]*)+", BASE):
    raise SystemExit(f"NAE_BASE must look like /beauty-school, not {BASE!r}")
# NAE_DOMAIN and NAE_LEGACY override the two settings above, for a test build only:
# the publish workflow builds with neither, so what is written in SITE is what goes
# live. Both must be a bare https address with no path.
for _key, _env in (("domain", "NAE_DOMAIN"), ("legacy", "NAE_LEGACY")):
    _v = (os.environ.get(_env) or SITE.get(_key) or "").strip().rstrip("/")
    if _v and not re.fullmatch(r"https://[a-z0-9-]+(\.[a-z0-9-]+)+", _v):
        raise SystemExit(f"{_env or _key} must look like https://example.ca, not {_v!r}")
    SITE[_key] = _v or None
if not SITE["domain"]:
    raise SystemExit("SITE has no domain")
if SITE["legacy"] == SITE["domain"]:
    raise SystemExit("SITE legacy is the old site somewhere else; it cannot be this site's own domain")
SITE["url"] = SITE["domain"] + BASE
LEGACY = SITE["legacy"]

# The phone number as a tap-to-call link. Most visitors are on a phone, and
# assets/events.js counts a tap on any tel: link as phone_click - a number left as
# plain text can be neither tapped nor counted (audit, 14 Dec 2026: 1 phone_click
# in 4,483 sessions while the number sat as text in the bar on every page).
_TEL_DIGITS = re.sub(r"\D", "", SITE["phone"])
TEL = f'<a href="tel:+1{_TEL_DIGITS}">{html.escape(SITE["phone"])}</a>'

# Root-relative addresses in a finished page: any attribute value starting with a
# single "/", every entry of a srcset, and url(/...) in inline styles.
_ROOT_ATTR = re.compile(r'(\s(?!srcset=)[\w:.-]+=)(["\'])/(?!/)')
_SRCSET = re.compile(r'(\ssrcset=)(["\'])([^"\']*)\2')
_CSS_URL = re.compile(r'(url\(\s*["\']?)/(?!/)')
# The migrated journal writes many of its own links out in full (https://naeinc.ca/...).
# They mean "this site", so in a subfolder they have to stay inside it.
_OWN_ABS = re.compile(r'(<(?:a|img)\b[^>]*?\s(?:href|src)=["\'])https?://(?:www\.)?naeinc\.ca(?=/)')
_OWN_LINK = re.compile(r'(<a\b[^>]*?\shref=["\'])((?:https?://(?:www\.)?naeinc\.ca)?/[^"\'#?]*)([^"\']*)(["\'])')
def relink(doc):
    """Sends a link to an old address on the redirect list straight to its new page."""
    def one(m):
        path = re.sub(r"^https?://(?:www\.)?naeinc\.ca", "", m.group(2))
        if path not in REDIRECTS:
            return m.group(0)
        return f"{m.group(1)}{REDIRECTS[path]}{m.group(4)}"
    return _OWN_LINK.sub(one, doc)

# Jules, 18 Dec 2026: "there should be an Inc. at the end of every NAE and National
# Association of Estheticians.. branding 101" (matching @nae.inc and naeinc.ca). Applied
# to every page as it is written, so templates, course data and the migrated journal
# all follow it. Visible text and the readable attributes only: never inside scripts,
# styles, quotes, code, addresses or file names. The Terms and Privacy pages keep
# their legal wording as written.
_BRAND = re.compile(r"(?<![\w@./-])(National Association of Estheticians|NAE)\b(?!\s*Inc\b)(?![-_/@]\w)(?!\.(?:ca|inc)\b)")
_BRAND_SKIP = ("script", "style", "blockquote", "q", "code", "pre", "textarea")
_BRAND_ATTR = re.compile(r'(\s(?:alt|title|aria-label|placeholder|content)=")([^"]*)(")')
_BRAND_LEGAL = ("/privacy/", "/terms/")
def _brand_text(t):
    return _BRAND.sub(lambda m: m.group(1) + (" Inc" if t[m.end():m.end() + 1] == "." else " Inc."), t)
def brand_inc(doc, path=""):
    if path in _BRAND_LEGAL and "<main" in doc and "</main>" in doc:
        # The legal wording inside <main> stays as written; header and footer follow.
        head, rest = doc.split("<main", 1)
        body, tail = rest.split("</main>", 1)
        return brand_inc(head) + "<main" + body + "</main>" + brand_inc(tail)
    out, skip = [], 0
    parts = re.split(r"(<(?:script|style)\b.*?</(?:script|style)\s*>|<!--.*?-->|<[^>]+>)", doc, flags=re.S | re.I)
    for part in parts:
        if not part:
            continue
        if not part.startswith("<"):
            out.append(part if skip else _brand_text(part))
            continue
        tag = re.match(r"<\s*(/?)\s*([a-zA-Z0-9]+)", part)
        if tag and tag.group(2).lower() not in ("script", "style"):
            name = tag.group(2).lower()
            if name in _BRAND_SKIP and not part.endswith("/>"):
                skip = max(skip + (-1 if tag.group(1) else 1), 0)
            elif not tag.group(1) and not skip:
                part = _BRAND_ATTR.sub(lambda m: m.group(1) + _brand_text(m.group(2)) + m.group(3), part)
        out.append(part)
    return "".join(out)

def rebase(doc):
    """Puts BASE in front of every root-relative address in a page. At the root it
    returns the page untouched, so the default build is unchanged byte for byte."""
    if not BASE:
        return doc
    def srcset(m):
        entries = [e.strip() for e in m.group(3).split(",")]
        entries = [BASE + e if e.startswith("/") and not e.startswith("//") else e for e in entries]
        return f"{m.group(1)}{m.group(2)}{', '.join(entries)}{m.group(2)}"
    doc = _OWN_ABS.sub(lambda m: m.group(1), doc)
    doc = _SRCSET.sub(srcset, doc)
    doc = _ROOT_ATTR.sub(lambda m: f"{m.group(1)}{m.group(2)}{BASE}/", doc)
    return _CSS_URL.sub(lambda m: f"{m.group(1)}{BASE}/", doc)

def slugify(s): return re.sub(r'[^a-z0-9]+','-',s.lower()).strip('-')
def money(n):   return "$" + format(int(n), ",d")
def hours_hi(d):
    ns = re.findall(r'(\d+)\s*(?:[-–]\s*(\d+))?\s*hours?', d or '')
    return max([float(b or a) for a,b in ns] or [0])

for c in _ALL_COURSES:
    c["slug"]  = slugify(c["name"])
    c["hi"]    = hours_hi(c["duration"])
    raw = (c.get("kitItems") or "").strip()
    # "Kit options: $400 A, $450 B" and "Custom kits ($500-$1200): tent, hose"
    # both put the pricing before a colon and the list after it.
    # Three shapes appear in the catalogue:
    #   "Fan, 3 lash trays, glue"                  - a plain list of contents
    #   "Kit options: $400 A, $450 B"              - pricing, then the options
    #   "Product purchase guide ($250-$500)"       - a note, nothing to list
    if ":" in raw:
        head, _, rest = raw.partition(":")
    elif "," in raw:
        head, rest = "", raw
    else:
        head, rest = raw, ""
    c["kitNote"]  = head.strip()
    c["kitList"]  = [x.strip() for x in re.split(r',(?![^(]*\))', rest) if x.strip()]
    # A course has a kit if it says so. Only an empty description, or one that
    # opens by saying there is no kit, counts as none.
    c["hasKit"]   = bool(raw) and not raw.lower().lstrip().startswith("no kit")
    c["kitFixed"] = bool(c.get("kitCost"))
    c["equipList"] = [x.strip() for x in (c.get("equipment") or "").split(",") if x.strip()]

# A course stays inside the guideline while its tuition is under $2,000 and its
# instruction is under 40 hours. The published wording is "less than $2,000", so
# exactly $2,000 is over the line, not on it (second review, 1 Oct 2026; this
# reverses an earlier reading). Kits are excluded deliberately: they are not
# tuition. Whether any course fits the guideline is not this file's to say.
#
# This warns, it does not stop the build. A pricing question is not a reason a
# website cannot be deployed, and refusing the build punished the wrong person
# at the wrong moment. A course that is over the line on purpose carries
# "capAck": true in the catalogue, which silences it for that course only -
# the data equivalent of dismissing the warning for good.
CAP_PRICE, CAP_HOURS = 2000, 40


def cap_breach(c):
    why = []
    if c["price"] >= CAP_PRICE: why.append(f"fee ${c['price']:,} is not under ${CAP_PRICE:,}")
    if c["hi"] >= CAP_HOURS:   why.append(f"{c['hi']:g} hours is not under {CAP_HOURS}")
    return why


over = [(c, cap_breach(c)) for c in COURSES if cap_breach(c) and not c.get("capAck")]
acked = [c["name"] for c in COURSES if cap_breach(c) and c.get("capAck")]

# Bundles name their components by frozen id, never by title, so renaming a course
# never silently empties the bundle it belongs to.
BY_ID = {c["id"]: c for c in COURSES}
ALL_BY_ID = {c["id"]: c for c in _ALL_COURSES}
for c in COURSES:
    ids = c.get("includes") or []
    # A programme still on sale cannot be made of a course that is no longer
    # taught. Which way to fix that - retire the programme too, or change what
    # it contains and so what it costs - is a decision, so stop and say so.
    gone = [ARCHIVED[i] for i in ids if i in ARCHIVED]
    if gone:
        raise SystemExit(
            f'{c["name"]} includes {", ".join(gone)}, which is archived. Archive '
            f'{c["name"]} as well, or take {", ".join(gone)} out of what it includes.')
    unknown = [i for i in ids if i not in BY_ID]
    if unknown:
        raise SystemExit(f'{c["name"]}: includes unknown course id(s) {unknown}')
    c["parts"] = [BY_ID[i] for i in ids]
    c["partsValue"] = sum(p["price"] for p in c["parts"])
    # Several nail courses share Basic Nail Training's kit menu. They reference
    # it rather than repeating the prices, which is how the three published
    # course lists drifted apart from each other in the first place.
    same = c.get("kitSameAsId")
    if same:
        # A shared kit menu outlives the course it was written for: retiring
        # that course does not make the kit list the others use any less true.
        if same not in ALL_BY_ID:
            raise SystemExit(f'{c["name"]}: kitSameAsId unknown {same}')
        src = ALL_BY_ID[same]
        c["kitList"], c["kitNote"] = list(src["kitList"]), src["kitNote"]
        c["hasKit"]   = src["hasKit"]
        c["kitFixed"] = src["kitFixed"]
        if not c.get("kitCost"): c["kitCost"] = src.get("kitCost", 0)
    pre = c.get("prerequisiteIds") or []
    gone = [ARCHIVED[i] for i in pre if i in ARCHIVED]
    if gone:
        raise SystemExit(
            f'{c["name"]} requires {", ".join(gone)} first, which is archived. Archive '
            f'{c["name"]} as well, or remove the requirement.')
    unknown_pre = [i for i in pre if i not in BY_ID]
    if unknown_pre:
        raise SystemExit(f'{c["name"]}: prerequisiteIds unknown {unknown_pre}')
    c["prereqs"] = [BY_ID[i] for i in pre]

# A bundle's kit is written as an internal reference - "Kit (1) + Kit (2)",
# "Kits 6-12" - which means nothing to a reader and produced an empty list. Where
# the components are known, the real contents are the union of their kits.
KITREF = re.compile(r'^\s*Kits?\s*[\(0-9]')
for c in COURSES:
    if not KITREF.match(c.get("kitItems") or ""): continue
    if c["parts"]:
        seen, merged = set(), []
        for part in c["parts"]:
            for item in part["kitList"]:
                k = item.lower()
                if k not in seen: seen.add(k); merged.append(item)
        c["kitList"], c["kitNote"] = merged, ""
    else:
        # No components to draw on. Keep whatever the line says after the
        # reference - "Kit (18) - Basic Body Sugaring prerequisite" is only
        # useful to a reader from the dash onwards.
        tail = re.sub(r'^\s*Kits?\s*\(?\d+[\)\-0-9]*\s*[-\u2013\u2014]?\s*', '', c["kitItems"] or "")
        c["kitList"], c["kitNote"] = [], tail.strip()
    c["partsHours"] = sum(p["hi"] for p in c["parts"])
    # Only claim a saving where the bundle delivers broadly the same instruction
    # time as its parts do separately. Where the programme compresses the hours
    # instead, the lower price is not a discount - the student is buying less
    # teaching - and presenting it as money saved would be a false comparison.
    c["comparable"] = bool(c["parts"]) and c["hi"] >= 0.85 * c["partsHours"]

# What each course teaches, in search wording (build/skills.py). A bundle with no
# list of its own teaches what its parts teach. A course nobody has tagged yet
# still publishes, with its own name as its only tag, and is listed at the end of
# the build so a line can be added - a new course in Inventory must never be
# held off the website for want of tags.
def _teaches(c):
    own = (SKILLS.get(c["id"]) or {}).get("teaches")
    if own:
        return list(own)
    out = []
    for p in c.get("parts") or []:
        for t in _teaches(p):
            if t not in out: out.append(t)
    return out or [c["name"]]
for c in COURSES:
    c["teaches"] = _teaches(c)
UNTAGGED = [c["name"] for c in COURSES if c["id"] not in SKILLS]
STALE_TAGS = sorted(set(SKILLS) - {c["id"] for c in _ALL_COURSES})
# Which bundles each course is taught inside, so its page can point at them.
for c in COURSES:
    c["inBundles"] = [b for b in COURSES if any(p["id"] == c["id"] for p in b.get("parts") or [])]

def loc_courses(l):
    sc = l.get("courseScope")
    if sc is None: return COURSES
    return [c for c in COURSES if c["id"] in sc]
def loc_addr(l):
    a = l.get("address") or {}
    if l.get("showAddress") == "full":
        return ", ".join(x for x in [a.get("line1"), a.get("city"), a.get("province"), a.get("postal")] if x)
    if l.get("showAddress") == "postal":
        return ", ".join(x for x in [a.get("city"), a.get("province"), a.get("postal")] if x)
    return ""


def ld_addr(l):
    """PostalAddress with the parts kept apart.

       loc_addr() builds one human string for the page, and feeding that same
       string to streetAddress put the town and the postal code inside the
       street line - and, for a location with no street on file, made
       "Niagara Falls, ON, L2H 0N1" the street, which is worse than saying
       nothing. Search engines match a postal code and a locality as their own
       fields, so give them their own fields. Whatever the location is willing
       to publish is what appears: showAddress still decides."""
    a = l.get("address") or {}
    show = l.get("showAddress")
    out = {"@type": "PostalAddress", "addressLocality": a.get("city") or l["name"],
           "addressRegion": a.get("province") or "ON", "addressCountry": "CA"}
    if show == "full" and a.get("line1"):
        out["streetAddress"] = a["line1"]
    if show in ("full", "postal") and a.get("postal"):
        out["postalCode"] = a["postal"]
    return out
OPEN = [l for l in LOCS if l["status"] == "open"]

# ---------------------------------------------------------------- shell
# Pages with nothing on them for a search engine: kept out of the index and
# out of the sitemap.
NOINDEX = {"/account/", "/account/test-purchase/", "/account/book/", "/careers/apply/", "/careers/apply/indeed/"}

# Redesign (Julia, 15 Dec 2026): Locations and Areas Served are one "Where we
# teach" page (studios plus the pop-up regions); /areas-served/ stays, linked
# from it. Workshops are the prescheduled dates on /classes/.
# Kalleigh, 17 Dec 2026 (via Jules): "Where We Teach" is "Locations", and the menu
# has "How to register", which points at the steps on /classes/ (no page of its own).
# It lands on a heading of its own above the steps, kept clear of the sticky
# header (Jules, 17 Dec 2026: the link landed half-way down the steps).
NAV = [("Courses","/courses/"),("Workshops","/classes/"),("Locations","/locations/"),
       ("How to register","/classes/#register"),("Our Team","/our-team/"),("Contact","/contact/"),]

def ld(*objs):
    """Structured data, emitted in the body because a page is a 4-tuple and
       Google reads JSON-LD wherever it finds it.

       Deliberately conservative about types. The organisation is an
       Organization, not an EducationalOrganization, and nothing here names a
       credential - the site does not characterise NAE's registration or
       accreditation status and its structured data must not either, since that
       is the copy a search engine is most likely to quote back."""
    out = []
    for o in objs:
        if not o: continue
        o = dict(o); o.setdefault("@context", "https://schema.org")
        out.append('<script type="application/ld+json">'
                   + json.dumps(o, ensure_ascii=False).replace("</", "<\\/")
                   + '</script>')
    return "".join(out)

def ld_org(full=False):
    """full=True adds every skill the courses teach, as knowsAbout - the one
       place a search engine is told everything the organisation teaches. Only
       the home page carries it; every course page names the organisation as its
       provider, and repeating the full list in each of those says nothing new."""
    return {"@type": "Organization", "name": SITE["legal"], "alternateName": SITE["short"],
            "url": SITE["url"] + "/", "logo": SITE["url"] + "/brand/nae-favicon-512.png",
            "telephone": SITE["phone"], "email": SITE["email"],
            "areaServed": sorted({l["region"] for l in OPEN}),
            **({"knowsAbout": ALL_SKILLS} if full else {}),
            # The same organisation's other website, while both are up: one entity
            # with two addresses, not two businesses with the same phone number.
            "sameAs": ([LEGACY + "/"] if LEGACY else []) + [u for _, u in SITE["social"]]}

def trim_title(t):
    """Drop only the boilerplate, and only when the title is too long.

       Google shows about sixty characters. Ninety-eight migrated titles run
       past that, and the part it cuts is the end - which on these pages is
       where the town usually sits. Local search is most of what this site is
       for, so a place name is the last thing that should be lost.

       So this removes whole segments, and only segments that are exactly the
       site's own name or the phrase "Beauty Certification Programs" - strings
       that repeat across dozens of pages and tell a searcher nothing. Anything
       else, including every place name, is left alone, and a title that still
       does not fit after that is left exactly as it was rather than truncated.
       Removing boilerplate cannot cost a ranking; guessing at wording can."""
    if len(t) <= TITLE_MAX:
        return t
    parts = [p.strip() for p in re.split(r"\s*\|\s*", t) if p.strip()]
    kept = [p for p in parts if p.lower() not in TITLE_BOILERPLATE]
    if not kept:
        return t
    trimmed = " | ".join(kept)
    return trimmed if len(trimmed) <= TITLE_MAX else t


TITLE_MAX = 60
TITLE_BOILERPLATE = {
    "nae",
    "national association of estheticians",
    "national association of estheticians inc.",
    "beauty certification programs",
    "beauty certification program",
}


def course_title(c):
    """Google shows roughly sixty characters and cuts the rest mid-word, so a
       title longer than that spends its most valuable characters on an ellipsis.
       Four course names are long enough that "<name> Training | NAE" overflows.
       Drop the least useful part first - the suffix says nothing a searcher
       typed, and "Training" is already implied by a course page - rather than
       truncating and losing the end of the name itself.

       A tagged course leads with what people search for (build/skills.py):
       "<search> Course | NAE", or the title written out for a bundle whose name
       says less than what it contains. The page heading keeps the course's own
       name either way; only the title in the search result changes."""
    s = SKILLS.get(c["id"]) or {}
    for t in (s.get("title"), s.get("search") and f"{s['search']} Course | {SITE['short']}"):
        if t and len(t) <= TITLE_MAX:
            return t
    for t in (f"{c['name']} Training | {SITE['short']}",
              f"{c['name']} | {SITE['short']}",
              f"{c['name']} Training",
              c["name"]):
        if len(t) <= 60:
            return t
    return c["name"]


def ld_crumbs(*pairs):
    return {"@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": i + 1, "name": n,
         **({"item": SITE["url"] + u} if u else {})}
        for i, (n, u) in enumerate(pairs)]}


def ga_tag():
    """The rebuild had no analytics of any kind. Cutting the domain over would
       have stopped the existing GA4 property receiving anything, with no
       before-and-after of the rebuild available afterwards.

       Emits nothing when NAE_GA4_ID is unset, so this changes the output only
       once someone supplies the id."""
    if not GA4_ID:
        return ""
    return (f'\n<script async src="https://www.googletagmanager.com/gtag/js?id={GA4_ID}"></script>'
            f'\n<script>window.dataLayer=window.dataLayer||[];'
            f'function gtag(){{dataLayer.push(arguments)}}'
            f'gtag("js",new Date());gtag("config","{GA4_ID}");</script>'
            f'\n<script src="/events.js" defer></script>')

def gtm_tag():
    """Google Tag Manager, as Google's standard install: the head snippet
       pushes gtm.start, which the container's page-view triggers wait for.
       Emitted after the account page's link guard (below), so a one-time code
       in the address is gone before the container can read the URL."""
    if not GTM_ID:
        return ""
    return ("\n<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':"
            "new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],"
            "j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src="
            "'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);"
            f"}})(window,document,'script','dataLayer','{GTM_ID}');</script>")

def meta_tag():
    """Meta's standard base code (PageView), plus window.naeMeta: the one place
       the site's own event names become Meta's standard events. Every page
       script that reports to Google Analytics hands the same event here.

       Only what the visitor did goes to Meta - an event name, a course id, a
       value in CAD - never a name, email, phone or anything typed: no advanced
       matching. Staff test purchases send nothing (checkout.js, blackfriday.js).
       No noscript image: a visitor without JavaScript is not tracked at all,
       and the compliance gate refuses third-party images.

       Emitted after the account page's link guard, so a one-time code in the
       address is gone before the pixel can read the URL."""
    if not META_PIXEL_ID:
        return ""
    return ("\n<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?"
            "n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;"
            "n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;"
            "s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script',"
            "'https://connect.facebook.net/en_US/fbevents.js');"
            f"fbq('init','{META_PIXEL_ID}');fbq('track','PageView');"
            "window.naeMeta=function(name,p){p=p||{};if(typeof fbq!=='function')return;"
            "var M={view_item:'ViewContent',generate_lead:'Lead',sign_up:'CompleteRegistration',"
            "begin_checkout:'InitiateCheckout',add_payment_info:'AddPaymentInfo',purchase:'Purchase',"
            "book_call_click:'Contact',phone_click:'Contact',email_click:'Contact',book_sessions:'Schedule'};"
            "var ev=M[name];if(!ev)return;var d={};"
            "var ids=(p.items||[]).map(function(i){return i&&i.item_id}).filter(Boolean);"
            "if(ids.length){d.content_ids=ids;d.content_type='product';}"
            "if(p.value!=null&&!isNaN(p.value)){d.value=Number(p.value);d.currency=p.currency||'CAD';}"
            "if(p.course_id)d.content_ids=[p.course_id];"
            "fbq('track',ev,d,p.transaction_id?{eventID:String(p.transaction_id)}:undefined);};</script>")

def gtm_noscript():
    """The no-JavaScript half of the standard install, first thing in <body>."""
    if not GTM_ID:
        return ""
    return (f'<noscript><iframe src="https://www.googletagmanager.com/ns.html?id={GTM_ID}" '
            'height="0" width="0" style="display:none;visibility:hidden"></iframe></noscript>\n')

# An emailed account link carries a one-time code after the # (#reset=...,
# #verify=...). This runs first in the account page's head, before analytics
# loads, takes the code off the address bar and leaves it in NAE_LINK for
# account.js - so nothing else on the page, analytics included, ever sees it.
# It listens too, ahead of anything else, for the code arriving in a tab that
# already shows the page, where only the part after # changes.
LINK_GUARD = ('\n<script>(function(){function take(){'
              'var m=/^#((?:reset|verify)=[A-Za-z0-9_-]{20,100})$/.exec(location.hash);if(!m)return;'
              'window.NAE_LINK=m[1];'
              'try{history.replaceState(null,"",location.pathname+location.search)}catch(e){}'
              'try{window.dispatchEvent(new Event("nae-link"))}catch(e){}}'
              'take();addEventListener("popstate",take);addEventListener("hashchange",take)})()</script>')

# Content is never hidden waiting for a scroll. The old fade-in-on-scroll left
# whole sections blank to anything that did not scroll (previews, screenshots,
# a fast skim), and fading every block in is a template habit rather than a
# choice (UX review, 10 Nov 2026). The hero keeps its one entrance.
REVEAL_JS = ""

# The picture a shared link shows (og:image / twitter:image), by page path. A
# page that has a photo of its own sets it with page_image(); every other page
# shows the brand card.
PAGE_IMAGE = {}
OG_DEFAULT = ("/brand/nae-og-share-1200x630.png", "National Association of Estheticians", 1200, 630)

def jpeg_size(path):
    """(width, height) from a JPEG's frame header, or None. Enough for the
       og:image size tags without an image library in the build."""
    try:
        with open(path, "rb") as f:
            d = f.read()
    except OSError:
        return None
    i = 2
    while i + 9 < len(d):
        if d[i] != 0xFF:
            i += 1; continue
        m = d[i + 1]
        if m in (0xC0, 0xC1, 0xC2):
            return int.from_bytes(d[i+7:i+9], "big"), int.from_bytes(d[i+5:i+7], "big")
        if m == 0xD8 or 0xD0 <= m <= 0xD7:
            i += 2; continue
        i += 2 + int.from_bytes(d[i+2:i+4], "big")
    return None

def page_image(path, rel, alt):
    """Use the media.json file rel (media/...) as path's link-preview picture."""
    src = media_url(rel)
    if not src:
        return
    wh = jpeg_size(os.path.join(ROOT, "assets", *str(rel).strip("/").split("/"))) or (None, None)
    PAGE_IMAGE[path] = (src, alt, *wh)

SOCIAL_ICON = {
    "Instagram": '<rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/>',
    "Facebook": '<path d="M14 8h3V4h-3a4 4 0 0 0-4 4v3H7v4h3v6h4v-6h3l1-4h-4V8z"/>',
    "LinkedIn": '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 10v7M8 7v.01M12 17v-4a2 2 0 0 1 4 0v4M12 10v7"/>',
}

def social_links():
    """NAE's social profiles at the foot of every page, as small icon buttons
       with their names for screen readers. The profiles are SITE["social"]."""
    links = "".join(
        f'<a class="soc" href="{E(u)}" rel="noopener me" target="_blank" aria-label="NAE on {E(n)}" title="{E(n)}">'
        f'<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" '
        f'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">{SOCIAL_ICON.get(n, "")}</svg></a>'
        for n, u in SITE["social"])
    return f'<div class="ftr-soc"><span>Follow NAE</span><div class="soc-row">{links}</div></div>'

def shell(title, desc, path, body, canonical=None):
    # While naeinc.ca is up, its Register and Book buttons send people here. Say so
    # in the footer of every page, with a link back, so nobody wonders whose site
    # this is when the address bar changes.
    legacy_line = (f'<br>Registration and payment site for '
                   f'<a href="{LEGACY}/">{E(LEGACY.split("//", 1)[1])}</a>') if LEGACY else ""
    robots = '\n<meta name="robots" content="noindex">' if path in NOINDEX else ""
    guard = LINK_GUARD if path == "/account/" else ""
    # A path is on this site; a full address is a page somewhere else that this one
    # is a copy of (LEGACY).
    canon = canonical if (canonical or "").startswith("https://") else SITE['url'] + (canonical or path)
    nav_html = "".join(
        '<a href="%s"%s>%s</a>' % (h, ' aria-current="page"' if h == path else '', E(n))
        for n, h in NAV)
    # Only the studios (Julia, 14 Dec 2026: "fix it"); Niagara Falls is pop-ups now.
    open_names = " &middot; ".join(E(l["name"]) for l in OPEN if l["id"] not in UNLISTED_STUDIOS)
    og_src, og_alt, og_w, og_h = PAGE_IMAGE.get(path, OG_DEFAULT)
    og_src = og_src if og_src.startswith("https://") else SITE["url"] + og_src
    og_wh = (f'\n<meta property="og:image:width" content="{og_w}">'
             f'\n<meta property="og:image:height" content="{og_h}">') if og_w and og_h else ""
    return f"""<!doctype html>
<html lang="en-CA"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{E(title)}</title>
<meta name="description" content="{E(desc)}">
<link rel="canonical" href="{E(canon)}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Lora:wght@700&family=Lato:wght@400;700&family=IBM+Plex+Mono:wght@400;500&family=Dancing+Script:wght@600&display=swap">
<link rel="stylesheet" href="/site.css">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" type="image/png" sizes="32x32" href="/brand/nae-favicon-32.png">
<link rel="icon" type="image/png" sizes="16x16" href="/brand/nae-favicon-16.png">
<link rel="apple-touch-icon" href="/brand/nae-favicon-180.png">
<meta property="og:type" content="website">
<meta property="og:site_name" content="{E(SITE['legal'])}">
<meta property="og:title" content="{E(title)}">
<meta property="og:description" content="{E(desc)}">
<meta property="og:url" content="{E(canon)}">
<meta property="og:locale" content="en_CA">
<meta property="og:image" content="{E(og_src)}">{og_wh}
<meta property="og:image:alt" content="{E(og_alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{E(title)}">
<meta name="twitter:description" content="{E(desc)}">
<meta name="twitter:image" content="{E(og_src)}">
<meta name="twitter:image:alt" content="{E(og_alt)}">
<script src="/src.js" defer></script>{robots}{guard}{ga_tag()}{gtm_tag()}{meta_tag()}
</head><body>
{gtm_noscript()}{promo_banner(path)}<header class="hdr"><div class="wrap">
  <a class="brand" href="/"><picture>
    <source srcset="/brand/nae-wordmark-white.png" media="(prefers-color-scheme:dark)">
    <img src="/brand/nae-wordmark-black.png" alt="National Association of Estheticians (NAE)" width="128" height="46" decoding="async"></picture><span>Ontario</span></a>
  <nav class="nav">{nav_html}</nav>
  <a class="acct" href="/account/"{' aria-current="page"' if path == "/account/" else ""}>Account</a>
  <a class="btn btn-p" href="{SITE['booking']}" rel="noopener">Book a Call</a>
  <details class="mnav"><summary aria-label="Menu"><span class="mnav-ic" aria-hidden="true"></span>Menu</summary>
    <nav class="mnav-list">{nav_html}<a href="/account/"{' aria-current="page"' if path == "/account/" else ""}>Account</a></nav></details>
</div></header>
<main>{body}</main>
<footer class="ftr"><div class="wrap">
  <div><span style="color:var(--ink);font-weight:700">{E(SITE['legal'])}</span><br>
    <a href="tel:+1{re.sub(r'\D', '', SITE['phone'])}">{E(SITE['phone'])}</a> &nbsp;&middot;&nbsp;
    <a href="mailto:{E(SITE['email'])}">{E(SITE['email'])}</a><br>
    <a href="{SITE['booking']}" rel="noopener">Book a Call or Tour</a> &nbsp;&middot;&nbsp; <a href="/careers/">Careers</a>{legacy_line}</div>
  <div>{open_names}</div>
  <div>Kits are optional and priced separately.<br>Certificate of completion issued on every course.</div>
  {social_links()}
</div></footer>{REVEAL_JS}</body></html>"""

# ---------------------------------------------------------------- partials
def mobile_bar(course):
    """A fixed bar on phones only. The stylesheet already reserves 74px at the
       foot of the page for it; without the bar that was just dead space."""
    return (f'<div class="mbar"><div><b class="tnum">{money(course["price"])}</b>'
            f'<span>excludes HST</span></div>'
            f'<a class="btn {"btn-o" if sellable_online(course) else "btn-p"}" href="{SITE["booking"]}" rel="noopener">Book a call</a></div>')

def sellable_online(c):
    """The same test the checkout Worker applies: a fee at or over the cap is not
    taken online unless the course carries capAck. Without this the page offered
    "Buy now" and the Worker then refused it."""
    return c["price"] < CAP_PRICE or bool(c.get("capAck"))


def course_deal_note(course):
    """A sale price for this course (content/holiday.json), under the regular
    price on its page, inside the deal's own window. Checkout charges it
    (worker/holiday.js); this only says so before the buyer gets there.
    The deals are read further down the file, so they are looked up when called."""
    out = []
    for d in holiday_live():
        if d.get("courseId") != course["id"]:
            continue
        out.append(f'<p class="deal-note" data-from="{E(d["starts"])}" data-to="{E(d["ends"])}" '
                   f'style="margin:.5rem 0 0;font-size:.92rem"><strong>{E(deal_tag(d))}: '
                   f'{money(d["price"])}</strong> + HST until {E(d["endsText"])} '
                   f'(regular {money(course["price"])}). Taken off at checkout.</p>')
    if not out:
        return ""
    return ("".join(out) + '<script>(function(){var n=new Date().toISOString();'
            'document.querySelectorAll(".deal-note[data-to]").forEach(function(p){'
            'if(p.getAttribute("data-to")<=n||p.getAttribute("data-from")>n)p.remove();});})();</script>')

def booking_rail(course=None, location=None):
    price = ""
    # The question form is on the Contact page; from a course, it opens with
    # that course already chosen.
    ask = f'/contact/?course={course["id"]}#ask' if course else "/contact/#ask"
    # Paying sits inside the booking card rather than adrift at the foot of the
    # page: the card is where someone has already decided, and a buy control
    # anywhere else is a buy control nobody finds. Booking a call stays the
    # first action - most people still want to talk to somebody first.
    checkout = ""
    if course and sellable_online(course):
        # Which studios teach this one, so the buyer says where they are going
        # and the enrolment record knows. Without it a payment arrives with no
        # idea which location is expecting them.
        where = [l for l in OPEN if any(x["id"] == course["id"] for x in loc_courses(l))]
        studios = "|".join(f'{l["id"]}:{l["name"]}' for l in where)
        checkout = (f'<div id="checkout" class="co" hidden data-course="{course["id"]}" '
                    f'data-kit="{course.get("kitCost") or 0 if course["kitFixed"] else 0}" '
                    f'data-studios="{E(studios)}"></div>')
    if course:
        price = (f'<div class="price"><b class="tnum">{money(course["price"])}</b><i>CAD</i></div>'
                 f'<p style="font-size:.85rem;color:var(--muted);margin:.25rem 0 0">'
                 f'{"Optional kit " + money(course["kitCost"]) + " &middot; " if course["kitFixed"] else ("Kit options &middot; " if course["hasKit"] else "")}'
                 f'excludes HST</p>{course_deal_note(course)}<hr class="r">')
    # Where the course can be bought online, paying comes first and the call is
    # the second, outlined action beneath it (Jules, 4 Nov 2026). Where it can't,
    # the call is the only action and keeps the filled button.
    call_cls = "btn btn-o btn-blk" if checkout else "btn btn-p btn-blk"
    return f"""<aside class="rail"><div class="card">{price}
  {checkout}
  <p style="text-align:center;font-size:.85rem;color:var(--ink-2);margin:{'1rem' if checkout else '0'} 0 .6rem">
    Talk it through first <span class="dash-strong">&mdash;</span> dates, kit, and what the course covers.</p>
  <a class="{call_cls}" href="{SITE['booking']}" rel="noopener">Book a 15-minute call</a>
  <ul class="bul">
    <li>Pick a time that suits you <span class="dash-strong">&mdash;</span> no account needed.</li>
    <li>Kits are optional and never part of the course fee.</li>
    <li>Training dates are set directly with your trainer.</li>
    <li>Certificate of completion on finishing.</li></ul>
  <hr class="r">
  <p style="font-size:.89rem;color:var(--ink-2);margin:0">Call
    <a href="tel:+12899682028">{E(SITE['phone'])}</a>, email
    <a href="mailto:{E(SITE['email'])}">{E(SITE['email'])}</a>, or
    <a href="{ask}">send us a question</a>.</p>
</div></aside>"""

def crow(c):
    kit = (f'+ optional kit {money(c["kitCost"])}' if c["kitFixed"]
           else ("optional kit options" if c["hasKit"] else "no kit"))
    return (f'<a class="crow" href="/courses/{c["slug"]}/"><div><h3>{E(c["name"])}</h3>'
            f'<p>{E(c["duration"])}</p></div><div class="p">{money(c["price"])}<small>{kit}</small></div></a>')

# The 21 area pages that already rank, at the exact paths they hold today.
AREAS = [
 ("Toronto","loc-rch","/beauty-school-near-toronto/"),("Markham","loc-rch","/beauty-school-near-markham/"),
 ("Vaughan","loc-rch","/beauty-school-near-vaughan/"),("Newmarket","loc-rch","/beauty-school-near-newmarket/"),
 ("Aurora","loc-rch","/beauty-school-near-aurora/"),
 ("King City","loc-rch","/beauty-school-near-king-city-ontario-national-association-of-estheticians/"),
 ("Elgin Mills","loc-rch","/beauty-school-near-elgin-mills/"),("Bolton","loc-rch","/beauty-school-near-bolton/"),
 ("Pickering","loc-rch","/beauty-school-near-pickering/"),("Oshawa","loc-rch","/beauty-school-near-oshawa/"),
 # Niagara Falls and Fort Erie point at St. Catharines: Niagara Falls is no
 # longer a studio (Julia, 7 and 14 Dec 2026); its pop-ups are listed on /classes/.
 ("Niagara Falls","loc-stc","/beauty-school-near-niagara-falls/"),
 ("Niagara-on-the-Lake","loc-stc","/beauty-school-near-niagara-on-the-lake/"),
 ("Grimsby","loc-stc","/beauty-school-near-grimsby/"),("Lincoln","loc-stc","/beauty-school-near-lincoln/"),
 ("Fort Erie","loc-stc","/beauty-school-near-fort-erie/"),
 ("Port Colborne","loc-stc","/beauty-school-near-port-colborne/"),
 ("Wainfleet","loc-stc","/beauty-school-near-wainfleet/"),("Cayuga","loc-stc","/beauty-school-near-cayuga/"),
 ("Hamilton","loc-stc","/beauty-school-near-hamilton/"),("Stoney Creek","loc-stc","/beauty-school-near-stoney-creek/"),
]
# Regional pages (Julia, 14 Dec 2026): one page per region, named after the towns
# people search for, at /areas-served/<slug>/. Only St. Catharines and Richmond
# Hill are studios; everywhere else is served by the nearest studio and by
# pop-ups at instructors' own salons. A page never claims a studio in a town
# that has none. No city redirects to a region: the town pages in AREAS stay
# and link up to their region. A town earns its own page once it has something
# of its own, such as a pop-up there.
#   towns   - named in the title and on the page, in the order people search them
#   areas   - the AREAS town pages that sit under this region
#   studio  - the studio students from here train at
#   classes - studios whose prescheduled workshops (and pop-ups) are listed here
#   inside  - True when that studio is in the region itself
#   popups  - True when pop-ups run in the region today (named on the page)
REGIONS = [
 {"slug": "peel", "region": "Peel Region", "towns": ["Mississauga", "Brampton", "Caledon"],
  "title": "Mississauga & Brampton", "areas": ["Bolton"], "studio": "loc-rch", "classes": ["loc-rch"],
  "inside": False},
 {"slug": "york", "region": "York Region", "towns": ["Vaughan", "Markham", "Richmond Hill", "Newmarket", "Aurora"],
  "title": "Vaughan, Markham & Richmond Hill",
  "areas": ["Vaughan", "Markham", "Newmarket", "Aurora", "King City", "Elgin Mills"],
  "studio": "loc-rch", "classes": ["loc-rch"], "inside": True},
 {"slug": "toronto", "region": "Toronto", "towns": ["Toronto"], "title": "Toronto",
  "areas": ["Toronto"], "studio": "loc-rch", "classes": ["loc-rch"], "inside": False},
 {"slug": "hamilton", "region": "Hamilton", "towns": ["Hamilton", "Stoney Creek"], "title": "Hamilton",
  "areas": ["Hamilton", "Stoney Creek"], "studio": "loc-stc", "classes": ["loc-stc"], "inside": False},
 {"slug": "niagara", "region": "Niagara Region",
  "towns": ["St. Catharines", "Niagara Falls", "Welland", "Thorold", "Fort Erie", "Niagara-on-the-Lake",
            "Grimsby", "Lincoln", "Port Colborne", "Pelham"],
  "title": "St. Catharines, Niagara Falls & Welland",
  "areas": ["Niagara Falls", "Niagara-on-the-Lake", "Grimsby", "Lincoln", "Fort Erie",
            "Port Colborne", "Wainfleet", "Cayuga"],
  "studio": "loc-stc", "classes": ["loc-stc", "loc-nf"], "inside": True, "popups": True},
]
def region_path(r): return f"/areas-served/{r['slug']}/"
_AREA_BY_CITY = {c: (c, l, p) for c, l, p in AREAS}
for _r in REGIONS:
    for _c in _r["areas"]:
        if _c not in _AREA_BY_CITY:
            raise SystemExit(f"REGIONS {_r['slug']}: {_c} is not a town page in AREAS")
REGION_OF = {c: r for r in REGIONS for c in r["areas"]}

def page_region(r):
    # Julia, 14 Dec 2026: keep it general. Hands-on locations near each region
    # are still being secured, so a region without a studio names no studio and
    # no address; it sells the course now, theory first, with hands-on training
    # once local dates are set. No date is promised.
    l = next((x for x in LOCS if x["id"] == r["studio"]), None)
    if l is None or l["status"] != "open":
        raise SystemExit(f"REGIONS {r['slug']}: studio {r['studio']} is not an open studio in locations.json")
    title, first = r["title"], r["towns"][0]
    addr = loc_addr(l)
    if r["inside"]:
        lede = (f"Train at our {E(l['name'])} studio in small groups or one-to-one, or join a prescheduled workshop"
                + (", including pop-ups at our instructors' own salons" if r.get("popups") else "")
                + ". Enrol now and start with the theory.")
        step3 = (f"Train hands-on at the {E(l['name'])} studio or at a prescheduled workshop, on dates "
                 f"set with your trainer.")
        when_q = (f"Is there an NAE studio in {E(r['region'])}?",
                  f"Yes, in {E(l['name'])}{', at ' + E(addr) if addr else ''}.")
    else:
        lede = (f"Hands-on beauty training is coming to {E(title)}. Enrol now and start with the theory, "
                f"then finish your hands-on training near you once local dates are set.")
        step3 = f"Train hands-on near {E(first)}. We'll arrange your sessions once local dates are set."
        when_q = (f"When does hands-on training start near {E(first)}?",
                  f"We're securing locations near {E(title)} now. Enrol today and start with the theory; "
                  f"we'll arrange your hands-on sessions once local dates are set.")
    workshops = ""
    if r["inside"]:
        cards = class_cards([k for k in upcoming_classes() if k["studio"] in r["classes"]],
                            empty=f"No workshops are booked near {title} right now. New dates are added here as they are set.")
        workshops = f"""
  <div class="card" id="bf"><h2 style="margin-bottom:.35rem">Upcoming workshops</h2>
    <p style="color:var(--muted);font-size:.9rem;margin-bottom:1rem">Prescheduled workshops in
      {E(r['region'])}. Pick one, pay online, and your spot is booked.</p>
    <p class="co-msg" data-msg hidden></p>
    <div data-live-classes data-studios="{E(','.join(r['classes']))}" data-near="{E(title)}">{cards}</div>
    <p style="margin:1rem 0 0"><a href="/classes/">See every workshop</a></p></div>"""
    notify_href = f"/contact/?popup={quote(title)}#ask"
    host_href = f"/contact/?host={quote(title)}#ask"
    pages = [_AREA_BY_CITY[c] for c in r["areas"]]
    named = [t for t in r["towns"] if t not in r["areas"]]
    towns = ('<div class="acols">' + "".join(f'<a href="{p}">{E(c)}</a>' for c, _, p in pages)
             + "".join(f'<span>{E(t)}</span>' for t in named) + '</div>')
    picks = loc_courses(l)[:6]
    body = f"""<div class="wrap pad">
<p class="bcrumb"><a href="/areas-served/">Areas served</a><span>/</span><span>{E(title)}</span></p>
<div class="two"><div class="stack">
  <div class="card"><p class="eyebrow">Areas served &middot; {E(r['region'])}</p>
    <h1 style="margin-bottom:.8rem">Beauty courses near {E(title)}</h1>
    <p class="lede">{lede}</p>
    <a class="btn btn-p" href="/courses/">Browse courses</a></div>
  <div class="card"><h2 style="margin-bottom:.8rem">How it works</h2><ol class="bul">
    <li>Choose your course and enrol.</li>
    <li>Start with the theory straight away.</li>
    <li>{step3}</li></ol></div>{workshops}
  <div class="card"><h2 style="margin-bottom:.35rem">Courses you can start now</h2>
    <p style="color:var(--muted);font-size:.9rem;margin-bottom:1rem">A few of our courses.
      <a href="/courses/">See all courses</a>.</p>{''.join(crow(c) for c in picks)}</div>
  <div class="card"><h2 style="margin-bottom:.5rem">Pop-ups near {E(first)}</h2>
    <p style="color:var(--ink-2)">We're adding hands-on locations near {E(title)}, hosted at local salons.</p>
    <div class="two-acts" style="display:flex;flex-wrap:wrap;gap:.8rem;margin-top:.9rem">
      <div style="flex:1 1 15rem"><p style="margin:0 0 .5rem"><strong>Want a pop-up near you?</strong>
        Tell us which course you're interested in and we'll keep you posted.</p>
        <a class="btn btn-p" href="{notify_href}">Request a pop-up</a></div>
      <div style="flex:1 1 15rem"><p style="margin:0 0 .5rem"><strong>Have a salon, or know someone who does?</strong>
        Suggest yourself or someone you know as a pop-up host.</p>
        <a class="btn btn-o" href="{host_href}">Suggest a host</a></div>
    </div></div>
  <div class="card"><h2 style="margin-bottom:1rem">Towns in this area</h2>{towns}</div>
  <div class="card"><h2 style="margin-bottom:.9rem">Questions from {E(title)} students</h2><div class="faq">
    <details open><summary>{when_q[0]}</summary><p>{when_q[1]}</p></details>
    <details><summary>Can I start before hands-on dates are set?</summary>
      <p>Yes. Every course starts with the theory, so you can begin as soon as you enrol.</p></details>
    <details><summary>Are kits included?</summary>
      <p>No. Kits are optional and priced separately from the course fee.</p></details>
  </div></div>
</div>{booking_rail()}</div></div>
{'<script src="/blackfriday.js" defer></script>' if r["inside"] else ""}"""
    desc = (f"Beauty courses for {title} students. Enrol now, start with the theory, and train "
            f"hands-on near you. Kits optional.")
    if len(desc) > 160:
        desc = f"Beauty courses near {title}. Enrol now and start with the theory."
    x = _region_media(r)
    page_image(region_path(r), x.get("og") or x.get("photo"),
               x.get("alt") or f"Beauty training near {title}")
    return (region_path(r), f"Beauty Courses Near {title} | {SITE['short']}", desc, body)

BLURB = {"lash":"Isolation, placement, retention and aftercare, practised on a live model with your trainer beside you.",
 "brow":"Mapping, product handling and finishing, worked up to a result you can repeat on a paying client.",
 "hair":"Attachment, blending and safe removal, practised on a mannequin head before any live work.",
 "skin":"Skin assessment, product selection and treatment technique, with the aftercare you send clients home with.",
 "remove":"Product temperature, application and removal, plus the skin preparation and aftercare either side of it.",
 "nails":"Preparation, application, shaping and finish, built up until the result is consistent.",
 "makeup":"Product choice and application, built up until the finished look is consistent.",
 "body":"Technique, client comfort and aftercare, taught to a standard you can work at."}
def subject(n):
    """The fallback for a course build/skills.py does not know yet: its section,
       guessed from its name. A tagged course says its own subject."""
    n=n.lower()
    for d,p in [("lash",r"lash|eyelash"),("brow",r"brow|microblad"),("nails",r"nail|pedicure|manicure|acrylic|gel"),
                ("hair",r"hair extension|weave|locs|micro link|micro loop|nano ring|fusion|tape-?in|braid"),
                ("skin",r"facial|microderm|skin"),("remove",r"wax|sugar|threading"),("makeup",r"make-?up")]:
        if re.search(p,n): return d
    return "body"

# Display order and labels for the subjects live in build/skills.py, beside the
# tags. The key is what the anchors and joins use; the label is display only, so
# renaming one breaks nothing.
SUBJECT_LABEL = dict(SUBJECTS)
for c in COURSES:
    c["subject"] = (SKILLS.get(c["id"]) or {}).get("subject") or subject(c["name"])
    if c["subject"] not in SUBJECT_LABEL or c["subject"] not in BLURB:
        raise SystemExit(f'{c["name"]}: subject {c["subject"]!r} is not one of '
                         f'{[k for k, _ in SUBJECTS]} (build/skills.py)')
    c["lede"] = ABOUT.get(c["id"]) or (SKILLS.get(c["id"]) or {}).get("lede") or BLURB[c["subject"]]

# Every skill taught anywhere, in subject order, each once. The organisation's
# knowsAbout on the home page, and the skills line under each subject on the
# course list.
SUBJECT_SKILLS = {}
for _k, _ in SUBJECTS:
    SUBJECT_SKILLS[_k] = []
    for _c in COURSES:
        if _c["subject"] != _k: continue
        for _t in _c["teaches"]:
            # An untagged course's only tag is its own name - not a skill.
            if _t not in SUBJECT_SKILLS[_k] and (_c["id"] in SKILLS or _t != _c["name"]):
                SUBJECT_SKILLS[_k].append(_t)
ALL_SKILLS = [t for k, _ in SUBJECTS for t in SUBJECT_SKILLS[k]]

def and_list(xs):
    """Lash, brow and nails - a list as a person would say it."""
    xs = list(xs)
    return xs[0] if len(xs) == 1 else ", ".join(xs[:-1]) + " and " + xs[-1] if xs else ""

def course_desc(c, at):
    """The search-result description: what it is, where, how long, what it costs.
       Google shows about 155-160 characters, so the fullest version that fits is
       used, dropping the least useful part first. Every fact comes from the
       catalogue; nothing is promised that the course page does not say."""
    s = SKILLS.get(c["id"]) or {}
    phrase = s.get("search") or c["name"]
    where = and_list(l["name"] for l in at) or "Ontario"
    hours = c["duration"].split("/")[0].strip()
    covers = [t for t in c["teaches"] if t != c["name"]]
    kit = ", kit optional" if c["hasKit"] else ""
    tail = f"{money(c['price'])} plus HST{kit}."
    options = []
    if len(covers) > 1:
        options.append(f"{phrase} course in {where}. Covers {and_list(t.lower() for t in covers)}. "
                       f"{hours}, certificate of completion. {tail}")
    if c.get("parts"):
        options.append(f"{phrase} course in {where}: {len(c['parts'])} methods in one programme. "
                       f"{hours}, certificate of completion. {tail}")
    options += [f"{phrase} course in {where}. {hours} of training, certificate of completion. {tail}",
                f"{phrase} course in {where}. {hours}, certificate of completion. {tail}",
                f"{phrase} course in {where}. {tail}",
                f"{phrase} course. {tail}"]
    for d in options:
        if len(d) <= 160:
            return d
    return options[-1]

PAGES = []   # (path, title, description, body)

def course_figure(c):
    src, alt = course_photo(c)
    return (f'<figure class="c-photo"><img src="{src}" alt="{E(alt)}" decoding="async"></figure>' if src else "")

def page_course(c):
    at = [l for l in OPEN if any(x["id"]==c["id"] for x in loc_courses(l))]
    sessions = (c["duration"].split("/")[1].strip() if "/" in c["duration"] else "set with your trainer")
    specs = [("Hours", c["duration"].split("/")[0].strip(), "full programme"),
             ("Sessions", sessions, ""), ("Course fee", money(c["price"]), "excludes HST"),
             ("Kit", money(c["kitCost"]) if c["kitFixed"] else ("Options" if c["hasKit"] else "None"),
              "optional, yours to keep" if c["hasKit"] else ""),
             ("Studios", ", ".join(l["name"] for l in at) or "To confirm", ""),
             ("Experience needed",
              ", ".join(p["name"] for p in c["prereqs"]) if c["prereqs"] else "None",
              "must be completed first" if c["prereqs"] else "starts from the beginning")]
    spec_html = "".join(f'<div><dt>{E(k)}</dt><dd>{E(v)}{f"<small>{E(s)}</small>" if s else ""}</dd></div>'
                        for k,v,s in specs)
    parts_html = ""
    if c["parts"]:
        saving = c["partsValue"] - c["price"]
        rows = "".join(
            f'<li><a href="/courses/{p["slug"]}/">{E(p["name"])}</a>'
            f'<span class="tnum">{money(p["price"])}</span></li>' for p in c["parts"])
        parts_html = (
          f'<div class="card c-parts"><h2 style="margin-bottom:.4rem">What this programme covers</h2>'
          f'<p style="color:var(--ink-2);font-size:.92rem;margin:0 0 .9rem">'
          f'{len(c["parts"])} methods, taught as one programme. '
          + ("The shared foundation is taught once rather than repeated, so the "
             "programme runs in less time than the courses take separately."
             if not c["comparable"] else
             "Booking them together costs less than booking each one on its own.")
          + '</p>'
          f'<ul class="parts">{rows}</ul>'
          + ((f'<div class="partsum"><span>Taken separately</span>'
              f'<b class="tnum">{money(c["partsValue"])}</b></div>'
              f'<div class="partsum now"><span>As one programme</span>'
              f'<b class="tnum">{money(c["price"])}</b></div>'
              + (f'<p class="save">You save {money(saving)}.</p>' if saving > 0 else ""))
             if c["comparable"] else
             f'<div class="partsum now"><span>Programme fee</span>'
             f'<b class="tnum">{money(c["price"])}</b></div>')
          + '</div>')
    kit_html = ""
    if c["hasKit"]:
        kit_html = (f'<div class="card c-kit"><h2 style="margin-bottom:.8rem">Your kit &mdash; optional</h2>'
          f'<div class="kitbar"><div><em>Optional &middot; not part of the course fee</em>'
          f'<div style="margin-top:.2rem"><b>{money(c["kitCost"]) if c["kitFixed"] else E(c["kitNote"] or "Options available")}</b> '
          f'<span style="font-size:.85rem;color:var(--muted)">&mdash; yours to keep</span></div></div>'
          + (f'<span class="chip">{len(c["kitList"])} {"items" if c["kitFixed"] else "options"}</span>'
             if c["kitList"] else "") + '</div>'
          + (f'<p style="font-size:.9rem;color:var(--ink-2);margin:.1rem 0 0"><b>{E(c["kitNote"])}</b></p>'
             if c["kitNote"] and c["kitFixed"] else "")
          + f'<p style="font-size:.9rem;color:var(--ink-2)">You can take this course without the kit. '
          f'The course fee is the same either way.</p>'
          f'<ul class="kit">{"".join(f"<li>{E(i[:1].upper()+i[1:])}</li>" for i in c["kitList"])}</ul>'
          + (f'<hr class="r"><h3 style="margin-bottom:.5rem">Equipment you will train on</h3>'
             f'<p style="color:var(--ink-2);font-size:.92rem;margin:0">{E(" · ".join(c["equipList"]))}</p>'
             if c["equipList"] else "") + '</div>')
    faqs = [("What is included in the fee?", "Your sessions with the trainer, the materials used during them, and a certificate of completion."),
            ("Do I have to buy the kit?", "No. The kit is optional and is not part of the course fee. The price is the same without it."
                if c["hasKit"] else "There is no kit for this course."),
            ("Do I need experience?",
             ("You need to have completed "
              + " and ".join(p["name"] for p in c["prereqs"])
              + " first. Beyond that the course starts from the beginning.")
             if c["prereqs"] else "No. The course starts from the beginning."),
            ("How long does it take?", c["duration"].replace(" / ", " of instruction, across ") + "."),
            ("What do I get at the end?", f"A certificate of completion from {SITE['legal']}, issued once you have finished the practical hours and the assessment."),
            ("If I pay now, when do I train?", "Book your training dates within two weeks of payment.")]
    if c["parts"]:
        faqs.insert(1, ("Can I take just one of these methods?",
            "Yes. Each method is also offered on its own. Taking them as one programme "
            "costs less than booking them separately and the shared theory is taught once."))
    faq_html = "".join(f'<details{" open" if i==0 else ""}><summary>{E(q)}</summary><p>{E(a)}</p></details>'
                       for i,(q,a) in enumerate(faqs))
    # The skills this course covers, under its name. Left off where the only tag
    # is the course's own name - that would just repeat the heading.
    covers = [t for t in c["teaches"] if t != c["name"]]
    skills_html = ((f'<div class="skills"><p class="skills-h">Skills covered</p><ul>'
                    + "".join(f"<li>{E(t)}</li>" for t in covers) + '</ul></div>') if covers else "")
    # Where to go next: the programmes this course is part of, then other courses
    # in the same subject. Courses already listed above as this programme's parts
    # are not repeated.
    shown = {p["id"] for p in c["parts"]} | {b["id"] for b in c["inBundles"]} | {c["id"]}
    sib = [x for x in COURSES if x["subject"] == c["subject"] and x["id"] not in shown][:4]
    related_html = ""
    if c["inBundles"]:
        related_html += ('<div class="card c-rel"><h2 style="margin-bottom:.35rem">Also taught as part of</h2>'
                         f'<p style="color:var(--muted);font-size:.9rem;margin-bottom:1rem">{E(c["name"])} '
                         f'is one of the methods in {"these programmes" if len(c["inBundles"]) > 1 else "this programme"}.</p>'
                         + "".join(crow(b) for b in c["inBundles"]) + '</div>')
    if sib:
        related_html += ('<div class="card c-rel"><h2 style="margin-bottom:1rem">Related courses</h2>'
                         + "".join(crow(x) for x in sib) + '</div>')
    desc = course_desc(c, at)
    url = f"{SITE['url']}/courses/{c['slug']}/"
    phrase = (SKILLS.get(c["id"]) or {}).get("search") or c["name"]
    body = f"""<div class="wrap pad">
<p class="bcrumb"><a href="/courses/">Courses</a><span>/</span><span>{E(c['name'])}</span></p>
<div class="two"><div class="stack">
  <div class="card c-intro">{course_figure(c)}<a class="chip" href="/courses/#{c['subject']}">{E(SUBJECT_LABEL[c['subject']])}</a>
    <h1 style="margin:.7rem 0 .8rem">{E(c['name'])}</h1>
    <p class="lede">{E(c['lede'])} The programme runs {E(c['duration'].replace(' / ',' across '))}, scheduled around your availability.</p>
    {skills_html}</div>
  {video_card(_video(course=c["id"], subject=c["subject"]))}
  <div class="card c-specs"><h2 style="margin-bottom:1rem">At a glance</h2><dl class="specs">{spec_html}</dl></div>
  {parts_html}
  {kit_html}
  <div class="card c-faq"><h2 style="margin-bottom:.9rem">Common questions</h2><div class="faq">{faq_html}</div></div>
  {related_html}
</div>{booking_rail(course=c)}</div>{mobile_bar(c)}</div>"""
    body += '<script src="/checkout.js" defer></script>'
    # Google stopped showing course rich results in 2025; this is here so that
    # search engines and AI answer engines read the same facts the page shows -
    # including what the course teaches - rather than guessing them from layout.
    body += ld(
        {"@type": "Course", "name": c["name"],
         "description": desc,
         "url": url,
         "provider": ld_org(),
         # A tagged course says what it teaches even when that is just its name
         # ("Microblading"); the page leaves that off because it repeats the heading.
         **({"teaches": c["teaches"]} if c["id"] in SKILLS else ({"teaches": covers} if covers else {})),
         "keywords": ", ".join(dict.fromkeys([t.lower() for t in c["teaches"]] + [f"{phrase.lower()} course"])),
         **({"coursePrerequisites": [{"@type": "Course", "name": p["name"],
                                      "url": f"{SITE['url']}/courses/{p['slug']}/"} for p in c["prereqs"]]}
            if c["prereqs"] else {}),
         **({"hasPart": [{"@type": "Course", "name": p["name"],
                          "url": f"{SITE['url']}/courses/{p['slug']}/"} for p in c["parts"]]}
            if c["parts"] else {}),
         "offers": {"@type": "Offer", "price": c["price"], "priceCurrency": "CAD",
                    "category": "Tuition", "url": url},
         "hasCourseInstance": [
             {"@type": "CourseInstance", "courseMode": "onsite",
              "location": {"@type": "Place", "name": l["name"], "address": ld_addr(l)}}
             for l in at]},
        ld_crumbs(("Courses", "/courses/"), (c["name"], None)))
    return (f"/courses/{c['slug']}/", course_title(c), desc, body)

# Towns where prescheduled workshops run as pop-ups, so "not currently" would be
# wrong. Kept general (Julia, 14 Dec 2026): no salon or address here.
POPUP_TOWNS = {"Niagara Falls": 'Sometimes. Prescheduled workshops run in Niagara Falls from time to time: '
                                'see <a href="/classes/">upcoming classes</a>. Otherwise, Niagara Falls students '
                                'train at our St. Catharines studio.'}

def page_area(city, locid, path):
    l = next((x for x in LOCS if x["id"] == locid), None)
    if l is None:
        # These pages hold their addresses for search traffic, so dropping one
        # quietly is not an option, and which studio should take it over is a
        # decision. Stop and say so.
        raise SystemExit(f"{path} (near {city}) is served from studio {locid}, which is no longer "
                         f"in locations.json.\nPoint it at another studio in AREAS in build/build.py.")
    picks = [c for c in loc_courses(l)][:6]
    # Up to its region's page (REGIONS), where there is one.
    r = REGION_OF.get(city)
    hub = f'<a href="{region_path(r)}">{E(r["title"])}</a><span>/</span>' if r else ""
    body = f"""<div class="wrap pad">
<p class="bcrumb"><a href="/areas-served/">Areas served</a><span>/</span>{hub}<span>{E(city)}</span></p>
<div class="two"><div class="stack">
  <div class="card"><p class="eyebrow">Areas served &middot; {E(l['region'])}</p>
    <h1 style="margin-bottom:.8rem">Beauty school near {E(city)}</h1>
    <p class="lede">{E(city)} students train at our {E(l['name'])} studio. Small groups and one-to-one
      sessions, scheduled around your availability.</p></div>
  <div class="card"><h2 style="margin-bottom:.8rem">Getting to {E(l['name'])} from {E(city)}</h2>
    <p style="color:var(--ink-2);margin:0">{E(loc_addr(l)) or 'Address on request.'}
      If you are travelling in, you can book longer days rather than coming weekly.
      Parking details come with your booking confirmation.</p></div>
  <div class="card"><h2 style="margin-bottom:.35rem">Courses at {E(l['name'])}</h2>
    <p style="color:var(--muted);font-size:.9rem;margin-bottom:1rem">Every course at
      {E(l['name'])} is open to you.</p>{''.join(crow(c) for c in picks)}</div>
  <div class="card"><h2 style="margin-bottom:.9rem">Questions from {E(city)} students</h2><div class="faq">
    <details open><summary>Do you teach in {E(city)} itself?</summary>
      <p>{POPUP_TOWNS.get(city) or f"Not currently. {E(city)} students train at the {E(l['name'])} studio."}</p></details>
    <details><summary>Are kits included?</summary>
      <p>No. Kits are optional and priced separately from the course fee.</p></details>
    <details><summary>Can I train over consecutive days?</summary>
      <p>Usually, yes. Tell us the dates that suit you and we will plan your sessions around them.</p></details>
  </div></div>
</div>{booking_rail(location=l)}</div></div>"""
    # The title and address stay exactly as they are - these pages carry the
    # search traffic. The description now names what can be learned there.
    desc = (f"{subjects_at(l, 4)} courses near {city}, Ontario, at our {l['name']} studio. "
            f"Kits optional, certificate of completion issued.")
    if len(desc) > 160:
        desc = (f"Beauty and esthetics training near {city}, Ontario. Courses at our {l['name']} studio. "
                f"Kits optional, certificate of completion issued.")
    return (path, f"Beauty School Near {city} | {SITE['short']}", desc, body)

def subjects_at(l, n=None):
    """'Lash, brow, hair extension and nail' - the subjects taught at a studio,
       in course-list order, as words for a sentence."""
    here = {c["subject"] for c in loc_courses(l)}
    words = [SUBJECT_WORD[k] for k, _ in SUBJECTS if k in here and k in SUBJECT_WORD]
    words = words[:n] if n else words
    s = and_list(words)
    return s[:1].upper() + s[1:]
# How each subject reads inside a sentence ("lash and nail courses"). Body & other
# has no single word, so it is left out of these lists rather than mislabelled.
SUBJECT_WORD = {"lash": "lash", "brow": "brow", "hair": "hair extension", "skin": "facial",
                "nails": "nail", "remove": "hair removal", "makeup": "makeup"}

# ---------------------------------------------------------------- photos and video
# Photos and video drop into assets/media/ and are named in content/media.json
# (README: "Photos and video"). Every spot keeps what the page showed before -
# the gradient card, the illustrated silhouette, a hero with no picture - until
# its file is really there, so a photo still on its way never shows as a broken
# image. A file is checked here, at build time, not in the browser.
MEDIA_FILE = os.path.join(ROOT, "content", "media.json")
MEDIA_NOTES = []                      # printed with the build summary
ASSET_LIMIT = 25 * 1024 * 1024        # Cloudflare serves no single file over 25 MiB
VIDEO_HEAVY = 12 * 1024 * 1024        # plays on the home page; heavier than this slows it
IMAGE_HEAVY = 1_500_000               # a photo shown at most ~1,200px wide

def _load_media():
    try:
        with open(MEDIA_FILE, encoding="utf-8") as fh:
            m = json.load(fh)
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as e:
        sys.exit(f"content/media.json could not be read: {e}")
    if not isinstance(m, dict):
        sys.exit("content/media.json must be one JSON object (see the README)")
    return m
MEDIA = _load_media()

def media_url(rel, kind="photo"):
    """The address of a file named in content/media.json that is really in
       assets/media/, or None so the caller keeps its placeholder."""
    rel = str(rel or "").strip().lstrip("/")
    if not rel:
        return None
    parts = rel.split("/")
    if parts[0] != "media" or ".." in parts:
        MEDIA_NOTES.append(f"{rel}: not used - files go in assets/media/ (name them media/...)")
        return None
    src = os.path.join(ROOT, "assets", *parts)
    if not os.path.isfile(src):
        MEDIA_NOTES.append(f"{rel}: named in content/media.json, not in assets/ yet - placeholder kept")
        return None
    try:
        size = os.path.getsize(src)
    except OSError as e:
        MEDIA_NOTES.append(f"{rel}: could not be read ({e}) - placeholder kept")
        return None
    if size > ASSET_LIMIT:
        sys.exit(f"{rel} is {size/1048576:.1f} MiB; Cloudflare will not serve a file over 25 MiB. "
                 f"Export it smaller (see the README) or take it out of content/media.json.")
    if kind == "video" and size > VIDEO_HEAVY:
        MEDIA_NOTES.append(f"{rel}: {size/1048576:.1f} MiB - used, but a lighter export loads faster")
    if kind == "photo" and size > IMAGE_HEAVY:
        MEDIA_NOTES.append(f"{rel}: {size/1048576:.1f} MiB - used, but 1,600px wide at ~80% JPEG is plenty")
    return "/" + quote(rel)

def _section(key):
    """One section of content/media.json as an object. The file is edited by
       hand, so a section of the wrong shape is reported and treated as empty
       rather than stopping the build with a Python error."""
    v = MEDIA.get(key)
    if v is None or isinstance(v, dict):
        return v or {}
    MEDIA_NOTES.append(f'"{key}" in content/media.json should be {{ ... }} - ignored')
    return {}

def _video(course=None, subject=None, home=False):
    """The video for a page from content/media.json "videos": a course's own,
       else its subject's; a subject page's; or the home page's. {} if none."""
    v = _section("videos")
    if home:
        x = v.get("home")
    else:
        cs, ss = v.get("courses"), v.get("subjects")
        x = ((cs if isinstance(cs, dict) else {}).get(course) if course else None) \
            or ((ss if isinstance(ss, dict) else {}).get(subject) if subject else None)
    return x if isinstance(x, dict) else {}

def video_card(x, wrap='<div class="card c-video">{}</div>'):
    """A page's video as a card (yt_section), or nothing."""
    sec = yt_section("video", x.get("youtube"), x.get("title") or "Watch", media_url(x.get("still")), cls="")
    return wrap.format(sec) if sec else ""

def _studio(l):
    v = _section("studios").get(slugify(l["name"]))
    if isinstance(v, str):            # "richmond-hill": "media/x.jpg" - plainly meant as the photo
        return {"photo": v}
    return v if isinstance(v, dict) else {}

def studio_photo(l):
    return media_url(_studio(l).get("photo"))

def focus_style(x):
    """media.json "focus": which part of a photo to keep when a frame crops it
       (CSS object-position, e.g. "50% 30%")."""
    f = str((x or {}).get("focus") or "").strip() if isinstance(x, dict) else ""
    return f' style="object-position:{E(f)}"' if re.fullmatch(r"\d{1,3}% \d{1,3}%", f) else ""

def studio_alt(l):
    return _studio(l).get("alt") or f"Inside the {l['name']} studio"

def yt_section(sid, yt, title, still, cls="pfsec reveal"):
    """A YouTube video as a still with a play button. Nothing is loaded from
       YouTube until the visitor presses play (no tracking, no weight on the
       page); without JavaScript the still is a plain link to the video. Empty
       unless yt looks like a YouTube video id."""
    yt = str(yt or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", yt):
        return ""
    img = f'<img src="{still}" alt="{E(title)}" loading="lazy" decoding="async">' if still else ""
    return (f'<section class="{cls}" id="{sid}"><h2 style="margin-bottom:.8rem">{E(title)}</h2>'
            f'<a class="pfyt" href="https://www.youtube.com/watch?v={yt}" data-yt="{yt}" '
            f'data-title="{E(title)}" aria-label="Play the video: {E(title)}" rel="noopener">{img}'
            f'<span class="pfplay" aria-hidden="true"></span></a>'
            f'<script>(function(){{var a=document.querySelector(\'.pfyt[data-yt="{yt}"]\');if(!a)return;'
            f'a.addEventListener("click",function(e){{e.preventDefault();var f=document.createElement("iframe");'
            f'f.src="https://www.youtube-nocookie.com/embed/"+a.getAttribute("data-yt")+"?autoplay=1&rel=0";'
            f'f.title=a.getAttribute("data-title");f.allow="autoplay; encrypted-media; picture-in-picture; fullscreen";'
            f'f.allowFullscreen=true;f.className="pfytf";a.replaceWith(f);}});}})();</script></section>')

def card_ph(l):
    """The picture strip on a studio card: the studio's photo, or the gradient."""
    src = studio_photo(l)
    if not src:
        return '<div class="ph" aria-hidden="true"></div>'
    # The card is a link already named by the studio's heading, so the photo
    # adds nothing to read aloud.
    return f'<div class="ph ph-img"><img src="{src}" alt="{E(studio_alt(l))}"{focus_style(_studio(l))} loading="lazy" decoding="async"></div>'

# The home video plays the way it does on naeinc.ca: on its own, muted and
# looping, with an Unmute button for its sound. Phones get the lighter export.
# It does not play for anyone who asked their device for less motion or to
# save data; they see the still, and the first frame with controls if there is
# no still, so the spot is never an empty box.
HERO_VIDEO_JS = ('\n<script>(function(){var v=document.querySelector("video[data-src]");if(!v)return;'
  'var mm=function(q){return window.matchMedia&&matchMedia(q).matches};'
  'var c=navigator.connection||{};var b=v.parentNode.querySelector(".hv-mute");'
  'var src=(!mm("(min-width: 700px)")&&v.dataset.srcPhone)||v.dataset.src;'
  'var play=!mm("(prefers-reduced-motion: reduce)")&&!c.saveData;'
  'if(play){v.src=src;v.autoplay=true;var p=v.play();if(p&&p.catch)p.catch(function(){v.controls=true;if(b)b.hidden=true});'
  'if(b){b.hidden=false;b.addEventListener("click",function(){v.muted=!v.muted;if(!v.muted)v.play();'
  'b.textContent=v.muted?"Unmute":"Mute";b.setAttribute("aria-pressed",String(!v.muted))})}}'
  'else if(!v.poster){v.preload="metadata";v.src=src;v.controls=true}'
  '})();</script>')

def hero_media():
    h = _section("home")
    poster = media_url(h.get("poster"))
    video = media_url(h.get("video"), "video")
    if not (poster or video):
        return ""
    alt = E(h.get("alt") or "A student training with an NAE trainer")
    if video:
        still = f' poster="{poster}"' if poster else ""
        phone = media_url(h.get("video_phone"), "video")
        phone = f' data-src-phone="{phone}"' if phone else ""
        return (f'<figure class="hero-media"><video muted loop playsinline preload="none"{still} '
                f'aria-label="{alt}" data-src="{video}"{phone}></video>'
                f'<button type="button" class="hv-mute" aria-pressed="false" hidden>Unmute</button>'
                f'</figure>' + HERO_VIDEO_JS)
    return f'<figure class="hero-media"><img src="{poster}" alt="{alt}" decoding="async"></figure>'

# Not listed on the home page or the Locations page (Julia, 7 Dec 2026): NAE
# is moving to pop-ups at the instructors' own salons. Their pages stay, and
# the Niagara Falls pop-ups are still booked under loc-nf.
UNLISTED_STUDIOS = {"loc-nf", "loc-kw"}
# Kalleigh, 17 Dec 2026 (Jules: "do what she says"): the site says "2 schools, 2 pop-ups".
POPUP_COUNT = 2
# Kalleigh, 17 Dec 2026 12:14 PM: "add on the website that we have 20 pop ups across
# Ontario and Ill get them organized over the next 3-4 weeks" (Jules, 18 Dec: "whatever
# Kalleigh says, GOES"). Worded as on the way, since her own text puts them weeks out.
POPUP_PLANNED = 20
# The founding year (CLAUDE.md: "The founding year is 2019 (confirmed by Jules).")
FOUNDED_YEAR = 2019

def team_people():
    """The real team from content/media.json, in the order listed. Empty until
       somebody is added, and the page keeps its illustrated placeholders."""
    out = []
    team = MEDIA.get("team") or []
    if not isinstance(team, list):
        MEDIA_NOTES.append('"team" in content/media.json should be [ ... ] - ignored')
        team = []
    for p in team:
        if not isinstance(p, dict):
            continue
        name = str(p.get("name") or "").strip()
        if not name:
            continue
        out.append({"name": name, "role": str(p.get("role") or "").strip(),
                    "group": "inst" if p.get("group") == "inst" else "lead",
                    "photo": media_url(p.get("photo"))})
    return out

def page_home():
    # Kalleigh, 18 Dec 2026, and Jules ("naeinc.ca homepage needs to be
    # replicated... minus the footer - keep our footer"): the home page follows
    # naeinc.ca's home page, section by section, in this site's colours so the
    # light and dark themes both work. Its facts are this site's own: the
    # course list and prices from the data, two studios plus pop-ups, and no
    # student counts or star ratings (CLAUDE.md, "No unsourced claims").
    subs = {}
    for c in COURSES: subs.setdefault(c["subject"], []).append(c)
    home_locs = [l for l in LOCS if l["id"] not in UNLISTED_STUDIOS]
    home_open = [l for l in home_locs if l["status"] == "open"]
    tel = re.sub(r"\D", "", SITE["phone"])
    call = f'<a class="btn btn-g hm-pill" href="tel:+1{tel}">Call {E(SITE["phone"])}</a>'
    book = f'<a class="btn btn-p hm-pill" href="{SITE["booking"]}" rel="noopener">Book a Call</a>'
    cats = "".join(
        f'<details class="hm-cat"><summary><span class="hm-cat-n">{E(" ".join(w[:1].upper() + w[1:] for w in label.split()))}</span>'
        f'<span class="hm-cat-c">{len(subs[k])} course{"" if len(subs[k]) == 1 else "s"}</span>'
        f'<span class="hm-cat-i" aria-hidden="true"></span></summary><ul>'
        + "".join(f'<li><span>{E(c["name"])}</span><span class="hm-cat-p">{money(c["price"])} + HST</span>'
                  f'<a class="hm-cat-a" href="/courses/{c["slug"]}/">View Course</a></li>'
                  for c in sorted(subs[k], key=lambda c: c["price"]))
        + '</ul></details>'
        for k, label in SUBJECTS if subs.get(k))
    icons = {
        1: '<path d="M4 5h16v12H4z M8 21h8 M12 17v4"/>',
        2: '<path d="M5 4h14v16H5z M9 9h6 M9 13h6"/>',
        3: '<path d="M4 6l8-3 8 3-8 3z M7 8v5c0 2 10 2 10 0V8"/>',
        4: '<path d="M12 3l2.6 5.4 5.9.8-4.3 4.2 1 5.9L12 16.6 6.8 19.3l1-5.9L3.5 9.2l5.9-.8z"/>',
    }
    steps = [
        ("Choose a Course", [f'<a href="tel:+1{tel}">Call {E(SITE["phone"])}</a>', 'Or <a href="/courses/">browse courses online</a>']),
        ("Register &amp; Book", ["Register and pay online", "Or call us to register"]),
        ("Study the Theory", ["Online or from the book", "Learn the safety basics first"]),
        ("Training Day", ["Hands-on, with your trainer beside you", "Get your certificate of completion"]),
    ]
    step_html = "".join(
        f'<li class="hm-step"><div class="hm-step-top"><span class="hm-step-ic">'
        f'<svg viewBox="0 0 24 24" aria-hidden="true">{icons[i]}</svg></span>'
        f'<span class="hm-step-no">{i:02d}</span></div><p class="hm-step-k">Step {i}</p>'
        f'<h3>{t}</h3><ul>{"".join(f"<li>{x}</li>" for x in pts)}</ul></li>'
        for i, (t, pts) in enumerate(steps, 1))
    st = next((l for l in home_open if l["id"] == "loc-stc"), home_open[0] if home_open else None)
    about_pic = card_ph(st) if st else ""
    kal = next((x for x in PEOPLE if x.get("slug") == "kalleigh-sharp"), None)
    kal_photo = (MEDIA.get("people", {}).get("kalleigh-sharp", {}) or {}).get("photo")
    kal_img = (f'<img src="/{kal_photo}" alt="Kalleigh Sharp, founder and CEO of {SITE["legal"]}" loading="lazy" decoding="async">'
               if kal_photo else "")
    studios = " &middot; ".join(E(l["name"]) for l in home_open)
    school_btns = "".join(f'<a class="btn btn-g hm-pill" href="/locations/{slugify(l["name"])}/">{E(l["name"])}</a>' for l in home_open)
    body = f"""<section class="hm-mast"><div class="wrap">
  <p class="hm-mast-n">{E(SITE["legal"])}</p>
  <p class="hm-mast-t"><span>Beauty Courses</span><span class="hm-mast-sep" aria-hidden="true"> | </span><span>Become an Esthetician</span></p></div></section>
<section class="hm-video">{hero_media()}</section>
<section class="wrap hm-sec">
  <h1 class="hm-h">Join Our Beauty School</h1>
  <h2 class="hm-h2">{datetime.date.today().year} Beauty Courses, Training &amp; Kits</h2>
  <p class="hm-sub">Course enrolment, hands-on practical training and optional starter kits</p>
  <p class="hm-hint">Tap a category (+) to see its courses</p>
  <div class="hm-cats">{cats}</div>
</section>
<section class="wrap hm-sec hm-narrow">
  <h2 class="hm-h"><a href="{SITE['booking']}" rel="noopener">Book a Call</a></h2>
  <p class="hm-strong">Beauty School in {and_list(l["name"] for l in home_open)}, with pop-ups across Ontario</p>
  <p>Start your career in beauty or expand your skills with NAE Inc. Our beauty school offers
    {len(COURSES)} beauty courses, with online theory and hands-on training.</p>
  <p class="hm-tag">How It Works</p>
  <h2 class="hm-h">Start Training in 4 Easy Steps</h2>
  <p class="hm-sub">From choosing your course to receiving your certificate, here&rsquo;s how it works.</p>
</section>
<section class="wrap hm-sec hm-tight"><ol class="hm-steps">{step_html}</ol>
  <p class="hm-btns">{book}{call}</p>
  <div class="hm-narrow">
  <p>Learn through online theory, practical workshops, private instruction or small-group classes. Training
    formats vary by course, and every course ends with a certificate of completion.</p>
  <p>With studios in {and_list(l["name"] for l in home_open)}, and {POPUP_COUNT} pop-ups today with {POPUP_PLANNED} across
    Ontario on the way, we welcome students from across Niagara and the Greater Toronto Area.</p>
  <p><strong>Find the right beauty course for you.</strong> Call us at <strong>{E(SITE["phone"])}</strong>
    to talk about course options, training dates or a school tour.</p></div>
</section>
<section class="wrap hm-sec">
  <h2 class="hm-h">About Us</h2>
  <p class="hm-motto">Empowering Confidence. Inspiring Entrepreneurship. Building Careers.</p>
  <div class="hm-about">{about_pic}<div>
    <h3>{E(SITE["legal"])}</h3>
    <p><strong>{E(SITE["legal"])}</strong> is a Canadian beauty education and training organization dedicated
      to empowering people through hands-on training, entrepreneurship and career development. Our courses are
      for people launching a new career, adding to the skills they have, or building a business in the beauty
      industry. We offer flexible online theory and practical, instructor-led workshops, so students build
      confidence and skills they can use.</p>
    <p>We believe beauty education is about more than learning a skill. It&rsquo;s about creating opportunities,
      building <strong>financial independence</strong>, and helping people reach their personal and professional goals.</p>
  </div></div>
  <div class="hm-stats">
    <div><b>{FOUNDED_YEAR}</b><span>Founded</span></div>
    <div><b>{len(home_open)}</b><span>Ontario schools</span></div>
    <div><b>{POPUP_COUNT}</b><span>Pop-ups today</span></div>
    <div><b>{len(COURSES)}</b><span>Beauty courses</span></div></div>
</section>
<section class="wrap hm-sec">
  <h2 class="hm-h">Meet Our Founder</h2>
  <div class="hm-founder">{kal_img}<div>
    <h3>Kalleigh Sharp</h3><p class="hm-role">Founder &amp; CEO</p>
    <p><a href="/our-team/kalleigh-sharp/">Kalleigh Sharp</a> is the Founder and CEO of {E(SITE["legal"])}, an
      entrepreneur, educator and advocate for accessible career education. She graduated from the University of
      Guelph, and in 2018 trained in hair extensions, lash extensions and microblading at Pro Beauty Academy,
      building a client list of her own.</p>
    <p>In June 2019 she partnered with a fellow esthetician and salon owner to build NAE Inc. around one idea:
      practical courses taught by people who do the work, at a price a student can manage without taking on debt.</p>
  </div></div>
</section>
<section class="wrap hm-sec"><div class="hm-band">
  <h2>Start Your Beauty Career With NAE Inc.</h2>
  <p>Whether you&rsquo;re entering the beauty industry for the first time or upgrading your professional skills,
    {E(SITE["legal"])} offers training designed to help you succeed.</p>
  <p class="hm-btns"><a class="btn hm-pill hm-band-b" href="{SITE['booking']}" rel="noopener">Book a Free Call</a>
    <a class="btn hm-pill hm-band-g" href="tel:+1{tel}">Call {E(SITE["phone"])}</a></p>
  <p class="hm-band-l"><strong>Schools:</strong> {studios} &middot; pop-ups across Ontario</p>
</div></section>
<section class="wrap hm-sec hm-narrow">
  <h2 class="hm-h">Find a Beauty School Near You</h2>
  <p>NAE Inc. trains students at our {and_list(l["name"] for l in home_open)} schools and at pop-ups across
    Ontario. Find the one closest to you.</p>
  <p class="hm-btns">{school_btns}<a class="btn btn-g hm-pill" href="/locations/">Pop-ups</a></p>
  <p><a href="/areas-served/">View all areas we serve</a></p>
</section>"""
    body += ld(ld_org(full=True),
               {"@type": "WebSite", "name": SITE["legal"], "url": SITE["url"] + "/"})
    desc = (f"{subject_sentence().capitalize()} courses across {len(OPEN)} Ontario studios. "
            f"{len(COURSES)} courses, optional kits, certificate of completion.")
    if len(desc) > 160:
        desc = (f"Hands-on beauty and esthetics training across {len(OPEN)} Ontario studios. "
                f"{len(COURSES)} courses, optional kits, certificate of completion.")
    return ("/", f"Beauty Courses in Ontario | {SITE['short']}", desc, body)

def home_faq(open_locs):
    """Common questions on the home page. Every answer restates something the
       site already says elsewhere (course pages, area pages, booking card), so
       the home page explains the basics without making a new claim."""
    studios = and_list(l["name"] for l in open_locs)
    qs = [("Do I need experience?",
           "No, most courses start from the beginning. A few advanced courses ask you to finish another "
           "course first, and each course page says so."),
          ("Where do I train?",
           f"At our studios in {studios}, and at pop-ups hosted at local salons as we add them. "
           "Training dates are set directly with your trainer."),
          ("How long is a course?",
           f"Between {hours_span().replace('&ndash;', ' and ')} hours of hands-on instruction, depending on the course. "
           "Each course page lists its hours and how many sessions they are spread across."),
          ("Are kits included?",
           "No. Kits are optional and priced separately from the course fee, and the course price is the same without one."),
          ("What do I get at the end?",
           f"A certificate of completion from {SITE['legal']}, issued once you have finished the practical hours "
           "and the assessment."),
          ("How do I pay?",
           "Most courses can be bought online from the course page. You can also book a call and we will take you "
           "through it. Prices exclude HST."),
          ("If I pay now, when do I train?",
           "Book your training dates within two weeks of payment. You can start the theory as soon as you enrol."),
          ("Can I talk to someone first?",
           f"Yes. Book a 15-minute call, phone {SITE['phone']}, or send us a question from the Contact page.")]
    items = "".join(
        f'<details{" open" if i == 0 else ""} itemscope itemprop="mainEntity" itemtype="https://schema.org/Question">'
        f'<summary itemprop="name">{E(q)}</summary>'
        f'<div itemscope itemprop="acceptedAnswer" itemtype="https://schema.org/Answer">'
        f'<p itemprop="text">{E(a)}</p></div></details>'
        for i, (q, a) in enumerate(qs))
    return (f'<div class="wrap pad" itemscope itemtype="https://schema.org/FAQPage">'
            f'<p class="eyebrow">Before you enrol</p><h2 style="margin-bottom:1rem">Common questions</h2>'
            f'<div class="faq">{items}</div></div>')

def subject_sentence():
    """'lash, brow, hair extensions, skin, nails, hair removal and makeup' - every
       subject with courses in it, from the list itself. It was typed out by hand,
       and stopped being true the first time a subject was added."""
    have = {c["subject"] for c in COURSES}
    return and_list(label.lower() for k, label in SUBJECTS if k in have and k != "body")

def hours_span():
    """The shortest and longest course, from the catalogue. Typed by hand it read
       2-27 while one programme runs 32-38 hours."""
    lo = min(float(re.search(r"\d+(?:\.\d+)?", c["duration"]).group()) for c in COURSES
             if re.search(r"\d", c["duration"] or ""))
    hi = max(c["hi"] for c in COURSES)
    return f"{lo:g}&ndash;{hi:g}"

# One page per subject, at the address the old site's "Beauty Courses" menu can
# link to (Vagisha, 3 Nov 2026: "for all these headings can I have respective
# pages"). Keyed by subject, so a course moves page when its subject changes.
SUBJECT_PAGE = {"lash": "lash-courses", "brow": "brow-courses", "hair": "hair-extension-courses",
                "skin": "face-and-skin-courses", "nails": "nail-technician-training",
                "remove": "hair-removal-courses", "makeup": "makeup-courses", "body": "other-beauty-courses"}
SUBJECT_TITLE = {"lash": "Lash courses", "brow": "Eyebrow courses", "hair": "Hair extension courses",
                 "skin": "Face and skin courses", "nails": "Nail technician training",
                 "remove": "Hair removal courses", "makeup": "Makeup courses", "body": "More beauty courses"}

def page_subject(k):
    cs = [c for c in COURSES if c["subject"] == k]
    title = SUBJECT_TITLE[k]
    skills = (f'<p class="csec-skills">{E(" · ".join(SUBJECT_SKILLS[k]))}</p>'
              if SUBJECT_SKILLS.get(k) else "")
    low = min(c["price"] for c in cs)
    body = (f'<div class="wrap pad"><nav class="crumb"><a href="/courses/">Courses</a> / {E(title)}</nav>'
            f'<p class="eyebrow">{len(cs)} course{"" if len(cs) == 1 else "s"}</p>'
            f'<h1 style="margin-bottom:.7rem">{E(title)}</h1>'
            f'<p class="lede" style="margin-bottom:1.2rem">{E(BLURB[k])} '
            f'<strong>Kits are optional</strong> and never part of the course fee.</p>{skills}'
            + video_card(_video(subject=k), '<div class="card c-video" style="margin-bottom:1.4rem">{}</div>')
            + "".join(crow(c) for c in cs)
            + f'<div class="cta reveal" style="margin-top:2rem"><div><strong>Not sure which course?</strong>'
              f'<span>Book a call and we will help you choose.</span></div>'
              f'<div class="ctab"><a class="btn btn-p" href="{SITE["booking"]}" rel="noopener">Book a call</a>'
              f'<a class="btn btn-g" href="/courses/">All courses</a></div></div></div>')
    desc = f"{title} at {SITE['short']}: {len(cs)} hands-on course{'' if len(cs) == 1 else 's'}, from {money(low)}."
    return (f"/{SUBJECT_PAGE[k]}/", f"{title} | {SITE['short']}", desc[:160], body)

# Subject blurbs and photos for /courses/ (redesign, Julia 15 Dec 2026).
SUBJECT_BLURB = {"lash": "Classic, hybrid and volume extensions, lifts and tints.",
                 "brow": "Mapping, shaping, lamination, tinting and microblading.",
                 "hair": "Fusion, tape-in, micro link, braid-in, weave and locs.",
                 "skin": "Facials and microdermabrasion.",
                 "nails": "Acrylic, gel and Gel X, pedicures and nail art.",
                 "remove": "Sugaring, waxing and threading, body to Brazilian.",
                 "makeup": "On yourself, or on clients as a working artist.",
                 "body": "Spray tan, massage, teeth whitening and the business side."}

def subject_photo(k):
    v = _section("subject_photos").get(k)
    v = v if isinstance(v, dict) else {}
    return media_url(v.get("photo")), (v.get("alt") or "")

NO_PHOTO_FALLBACK = {"crs-spray-tan", "crs-relaxation-massage"}   # the body photo is teeth whitening

def course_photo(c):
    """A course's own class photo (content/media.json "course_photos"), else
       its subject's, as (src, alt); (None, "") when neither fits."""
    v = _section("course_photos").get(c["id"])
    v = v if isinstance(v, dict) else {}
    src = media_url(v.get("photo"))
    if src:
        return src, (v.get("alt") or c["name"])
    if c["id"] in NO_PHOTO_FALLBACK:
        return None, ""
    return subject_photo(c["subject"])

def page_hero(kicker, title, lede, actions):
    """The intro video across the page with the headline on a white card over
       it, as naeinc.ca opens (Kalleigh, 15 Dec 2026). Without the video it is
       the card alone on the blush wash."""
    h = _section("home")
    poster = media_url(h.get("poster")); video = media_url(h.get("video"), "video")
    media = ""
    if video:
        still = f' poster="{poster}"' if poster else ""
        phone = media_url(h.get("video_phone"), "video")
        phone = f' data-src-phone="{phone}"' if phone else ""
        media = (f'<div class="phero-media"><video muted loop playsinline preload="none"{still} '
                 f'aria-label="{E(h.get("alt") or "NAE intro video")}" data-src="{video}"{phone}></video>'
                 f'<button type="button" class="hv-mute" aria-pressed="false" hidden>Unmute</button></div>'
                 + HERO_VIDEO_JS)
    elif poster:
        media = f'<div class="phero-media"><img src="{poster}" alt="" decoding="async"></div>'
    # Julia, 17 Dec 2026: the video carries words across the whole frame, so it
    # is shown whole (16:9, never cropped), beside the card on a wide screen and
    # above it on a phone, so the card is on the first screen too.
    return (f'<section class="phero{"" if media else " phero-plain"}"><div class="wrap phero-grid">{media}'
            f'<div class="phero-card"><p class="eyebrow">{kicker}</p><h1>{title}</h1>'
            f'<p class="lede">{lede}</p><div class="phero-act">{actions}</div></div></div></section>')

def ccard(c):
    kit = (f'Kit {money(c["kitCost"])} optional' if c["kitFixed"]
           else ("Kit options optional" if c["hasKit"] else "No kit needed"))
    master = "Master" in c["name"]
    tag = '<span class="ccard-tag">Master level</span>' if master else ""
    src, alt = course_photo(c)
    pic = (f'<img class="ccard-img" src="{src}" alt="{E(alt)}" loading="lazy" decoding="async">' if src else "")
    return (f'<a class="ccard{" ccard-m" if master else ""}{" ccard-p" if src else ""}" href="/courses/{c["slug"]}/">{pic}{tag}'
            f'<h3>{E(c["name"])}</h3><p>{E(c["duration"])}</p>'
            f'<span class="ccard-f"><b class="tnum">{money(c["price"])}</b><small>{kit}</small></span></a>')

CCHIPS_JS = ("<script>(function(){var n=document.querySelector('.cchips'),h=document.querySelector('.hdr'),"
    "t=document.querySelector('.cchips-sentinel'),r=document.documentElement;if(!n)return;"
    "var row=n.querySelector('.cchips-row'),links=[].slice.call(n.querySelectorAll('a[href^=\"#\"]'));"
    "function size(){r.style.setProperty('--hdr-h',(h?h.offsetHeight:0)+'px');r.style.setProperty('--chips-h',n.offsetHeight+'px');}"
    "size();addEventListener('resize',size);if(!('IntersectionObserver' in window))return;"
    "new IntersectionObserver(function(es){n.classList.toggle('is-stuck',!es[0].isIntersecting&&es[0].boundingClientRect.top<0);size();},"
    "{rootMargin:'-'+((h?h.offsetHeight:0)+1)+'px 0px 0px 0px'}).observe(t);"
    "var io=new IntersectionObserver(function(es){es.forEach(function(e){if(!e.isIntersecting)return;"
    "links.forEach(function(a){var on=a.getAttribute('href')==='#'+e.target.id;a.setAttribute('aria-current',on?'true':'false');"
    "if(on&&row.scrollWidth>row.clientWidth)row.scrollTo({left:a.offsetLeft-row.offsetLeft-16,behavior:'smooth'});});});},"
    "{rootMargin:'-40% 0px -55% 0px'});"
    "links.forEach(function(a){var s=document.getElementById(a.getAttribute('href').slice(1));if(s)io.observe(s);});})();</script>")

def page_courses():
    subs = {}
    for c in COURSES: subs.setdefault(c["subject"], []).append(c)
    live = [(k, label) for k, label in SUBJECTS if subs.get(k)]
    chips = "".join(
        f'<a href="#{k}">{E(label)} <span>from {money(min(c["price"] for c in subs[k]))}</span></a>'
        for k, label in live)
    secs = []
    for n, (k, label) in enumerate(live):
        cs = subs[k]
        src, alt = subject_photo(k)
        fig = (f'<figure class="csub-ph"><img src="{src}" alt="{E(alt)}" loading="lazy" decoding="async"></figure>'
               if src else f'<div class="csub-ph csub-ph-type" aria-hidden="true"><span>{E(label)}</span></div>')
        secs.append(
            f'<section class="csec csub{" csub-alt" if n % 2 else ""}" id="{k}"><div class="wrap">{fig}'
            f'<div class="csub-bd"><p class="csub-k">{len(cs)} course{"s" if len(cs) != 1 else ""} '
            f'&middot; from {money(min(c["price"] for c in cs))}</p>'
            f'<h2><a href="/{SUBJECT_PAGE[k]}/">{E(label)}</a></h2>'
            f'<p class="csub-blurb">{E(SUBJECT_BLURB.get(k, ""))}</p>'
            f'<div class="ccards">{"".join(ccard(c) for c in cs)}</div></div></div></section>')
    body = (page_hero(f"{len(COURSES)} hands-on courses",
                      "Learn with a trainer beside you",
                      f"One-on-one or in a small group: {E(subject_sentence())}. Every course ends with a "
                      f"certificate of completion, and training dates are set around your schedule.",
                      f'<a class="btn btn-p" href="#{live[0][0]}">Browse by subject</a>'
                      f'<a class="btn btn-o" href="{SITE["booking"]}" rel="noopener">Help me choose</a>')
            # The subject chips are the page's jump menu (Jules, 16 Dec 2026): centred, sticky
            # under the header, the subject in view filled in berry. Once stuck they drop the
            # "from" prices so the bar stays one slim row; on phones it is one swipeable row.
            # The sentinel sits above the bar, so the bar changing height can't flip it back.
            + f'<div class="cchips-sentinel" aria-hidden="true"></div>'
              f'<nav class="cchips" aria-label="Jump to a subject"><div class="wrap"><div class="cchips-row">{chips}</div></div></nav>'
              f'<p class="cchips-note">Prices are the full course fee before HST. Kits are always optional, so you can bring your own tools.</p>'
            + "".join(secs)
            + CCHIPS_JS
            + f'<section class="cta-band"><div class="wrap"><div><h2>Not sure where to start?</h2>'
              f'<p>Book a free 15-minute call. We\'ll talk through dates, the kit and what each course covers.</p></div>'
              f'<a class="btn" href="{SITE["booking"]}" rel="noopener">Book a 15-minute call</a></div></section>')
    # The whole list, grouped as the page groups it, with the prices the page
    # shows. One machine-readable index of everything NAE teaches and charges.
    body += ld({"@type": "OfferCatalog", "name": "Courses", "url": f"{SITE['url']}/courses/",
                "itemListElement": [
                    {"@type": "OfferCatalog", "name": label, "itemListElement": [
                        {"@type": "Offer", "price": c["price"], "priceCurrency": "CAD",
                         "itemOffered": {"@type": "Course", "name": c["name"],
                                         "url": f"{SITE['url']}/courses/{c['slug']}/",
                                         **({"teaches": c["teaches"]} if c["id"] in SKILLS else {})}}
                        for c in subs[k]]}
                    for k, label in SUBJECTS if subs.get(k)]})
    desc = (f"All {len(COURSES)} courses in {subject_sentence()}, with hours, fees "
            f"and optional kit prices.")
    if len(desc) > 160:
        desc = f"All {len(COURSES)} courses with hours, fees and optional kit prices."
    return ("/courses/", f"Beauty Courses & Prices | {SITE['short']}", desc, body)

def page_locations():
    shown = [l for l in LOCS if l["id"] not in UNLISTED_STUDIOS]
    cards = []
    for l in shown:
        src = studio_photo(l); addr = loc_addr(l); url = f"/locations/{slugify(l['name'])}/"
        img = (f'<img src="{src}" alt="{E(studio_alt(l))}"{focus_style(_studio(l))} loading="lazy" decoding="async">' if src
               else '<div class="ph" aria-hidden="true"></div>')
        is_open = l["status"] == "open"
        n = len(loc_courses(l))
        cards.append(
            f'<article class="scard"><a class="scard-ph" href="{url}" tabindex="-1" aria-hidden="true">{img}</a>'
            f'<div class="scard-bd"><p class="scard-k">{"Now enrolling" if is_open else "Coming soon"} &middot; {E(l["region"])}</p>'
            f'<h3><a href="{url}">{E(l["name"])}</a></h3>'
            + (f'<p class="scard-a">{E(addr)}<br><a href="tel:+1{re.sub(r"\D", "", l.get("phone") or SITE["phone"])}">'
               f'{E(l.get("phone") or SITE["phone"])}</a></p>' if addr else "")
            + (f'<p>{"All " + str(n) if n == len(COURSES) else str(n)} courses, in small groups or one-to-one.</p>' if is_open
               else '<p>Join the waiting list.</p>')
            + f'<div class="phero-act"><a class="btn btn-p" href="{url}">See the studio</a>'
              f'<a class="btn btn-o" href="{SITE["booking"]}" rel="noopener">Book a tour</a></div></div></article>')
    regs = []
    for r in REGIONS:
        st = next((x for x in LOCS if x["id"] == r["studio"]), None)
        if r.get("popups"):
            note = "Studio and pop-ups" if r.get("inside") else "Pop-ups"
        elif r.get("inside") and st:
            note = f"{st['name']} studio"
        else:
            note = "Start with the theory now"
        regs.append(f'<a class="rcard" href="{region_path(r)}"><span class="rcard-k">{E(r["region"])}</span>'
                    f'<b>{E(r["title"])}</b><span class="rcard-n">{E(note)}</span></a>')
    names = " and ".join(E(l["name"]) for l in shown if l["status"] == "open")
    body = (page_hero("Locations", f"{len([l for l in shown if l['status'] == 'open'])} schools, {POPUP_COUNT} pop-ups",
                      f"Train at our schools in {names}. Further away? Enrol now, start with the theory, "
                      f"and do the hands-on at a pop-up once local dates are set.",
                      '<a class="btn btn-p" href="#studios">See the studios</a>'
                      '<a class="btn btn-o" href="#popups">Find a pop-up</a>')
            + f'<section class="lsec" id="studios"><div class="wrap"><h2>Our studios</h2>'
              f'<div class="scards">{"".join(cards)}</div></div></section>'
            + f'<section class="lsec lsec-alt" id="popups"><div class="wrap"><h2>Pop-ups across Ontario</h2>'
              f'<p class="lede">{POPUP_PLANNED} pop-ups across Ontario on the way. Hands-on training at local salons. Pick your area to see what\'s open, '
              f'or ask us to bring a pop-up to you.</p><div class="rcards">{"".join(regs)}</div>'
              f'<p class="lsec-more"><a href="/areas-served/">Every town we serve</a></p></div></section>'
            + '<section class="cta-band"><div class="wrap"><div><h2>Don\'t see your city?</h2>'
              '<p>Tell us where you are and we\'ll look at a pop-up near you. Own a salon? Suggest yourself as a host.</p></div>'
              '<div class="phero-act"><a class="btn" href="/contact/?popup=My%20area#ask">Request a pop-up</a>'
              '<a class="btn btn-line" href="/contact/?host=My%20area#ask">Suggest a host</a></div></div></section>')
    # The sharpest studio preview stands for the page.
    best = max((l for l in shown if l["status"] == "open" and _studio(l).get("og")), default=None,
               key=lambda l: (jpeg_size(os.path.join(ROOT, "assets", *_studio(l)["og"].split("/"))) or (0, 0))[0])
    if best:
        page_image("/locations/", _studio(best)["og"], studio_alt(best))
    return ("/locations/", f"Locations: Schools & Pop-ups | {SITE['short']}",
            f"Beauty training at our {names.replace('&amp;', '&')} studios, plus pop-ups coming across "
            f"Ontario. Enrol now and start with the theory.", body)

def page_location(l):
    cs = loc_courses(l); addr = loc_addr(l)
    if l["status"] != "open":
        body = f"""<div class="wrap pad"><div style="max-width:660px">
  <p class="eyebrow">{E(l['region'])}</p><h1 style="margin-bottom:.8rem">{E(l['name'])}</h1>
  <span class="chip chip-q">Not open yet</span>
  <p class="lede" style="margin-top:1.1rem">We are not teaching in {E(l['name'])} yet. Our other studios
    take students travelling in.</p>
  <div class="lcards" style="margin-top:1.4rem">{''.join(
    f'<a class="lcard" href="/locations/{slugify(x["name"])}/">{card_ph(x)}'
    f'<div class="bd"><h2>{E(x["name"])}</h2><p>{E(x["region"])}</p></div></a>' for x in OPEN)}</div>
</div></div>"""
        return (f"/locations/{slugify(l['name'])}/", f"{l['name']} | {SITE['short']}",
                f"Beauty training coming soon to {l['name']}.", body)
    areas = [a for a in AREAS if a[1] == l["id"]]
    photo = studio_photo(l)
    st = _studio(l)
    photo_html = (f'<figure class="loc-photo"><img src="{photo}" alt="{E(studio_alt(l))}"{focus_style(st)} '
                  f'decoding="async"></figure>') if photo else ""
    page_image(f"/locations/{slugify(l['name'])}/", st.get("og") or st.get("photo"), studio_alt(l))
    tour = yt_section("tour", st.get("youtube"), st.get("youtube_title") or f"Tour the {l['name']} studio",
                      media_url(st.get("youtube_still")), cls="")
    tour_html = f'<div class="card">{tour}</div>' if tour else ""
    area_html = ('<div class="card"><h2 style="margin-bottom:1rem">Areas this studio serves</h2><div class="acols">'
                 + "".join(f'<a href="{p}">{E(c)}</a>' for c,_,p in areas) + '</div></div>') if areas else ""
    body = f"""<div class="wrap pad">
<p class="bcrumb"><a href="/locations/">Locations</a><span>/</span><span>{E(l['name'])}</span></p>
<div class="two"><div class="stack">
  {photo_html}<div class="card"><p class="eyebrow">{E(l['region'])}</p>
    <h1 style="margin-bottom:.8rem">{E(l['name'])}</h1>
    <p class="lede">Training in small groups and one-to-one, scheduled around your availability.</p>
    <hr class="r"><dl class="specs q">
      <div><dt>{'Postal code' if l.get('showAddress')=='postal' else 'Address'}</dt>
        <dd style="font-size:.92rem">{E(addr)}</dd></div>
      <div><dt>Phone</dt><dd>{TEL}</dd></div>
      <div><dt>Courses here</dt><dd>{len(cs)} of {len(COURSES)}</dd></div>
      <div><dt>Enrolling</dt><dd>Yes<small>current intake</small></dd></div></dl></div>
  {tour_html}<div class="card"><h2 style="margin-bottom:.35rem">Courses taught here</h2>
    <p style="color:var(--muted);font-size:.9rem;margin-bottom:1rem">{len(cs)} of the {len(COURSES)} courses
      run at this studio, covering {E(subjects_at(l).lower())} training.</p>{''.join(crow(c) for c in cs)}</div>
  {area_html}
</div>{booking_rail(location=l)}</div></div>"""
    body += ld(
        {"@type": "LocalBusiness", "name": f"{SITE['short']} {l['name']}",
         "parentOrganization": ld_org(),
         "url": f"{SITE['url']}/locations/{slugify(l['name'])}/",
         **({"image": SITE["url"] + photo} if photo else {}),
         "telephone": SITE["phone"], "email": SITE["email"],
         "address": ld_addr(l),
         # What is taught at this studio, as the skills each course covers.
         "knowsAbout": [t for k, _ in SUBJECTS for t in SUBJECT_SKILLS[k]
                        if any(t in c["teaches"] for c in cs)]},
        ld_crumbs(("Locations", "/locations/"), (l["name"], None)))
    desc = (f"{subjects_at(l)} courses in {l['name']}, {l['region']}. "
            f"{len(cs)} courses, optional kits, certificate of completion.")
    if len(desc) > 160:
        desc = (f"{subjects_at(l, 4)} courses in {l['name']}, {l['region']}. "
                f"{len(cs)} courses, optional kits, certificate of completion.")
    if len(desc) > 160:
        desc = f"Beauty and esthetics training in {l['name']}, {l['region']}. {len(cs)} courses."
    return (f"/locations/{slugify(l['name'])}/", f"{l['name']} Beauty School | {SITE['short']}", desc, body)

def _region_media(r):
    v = _section("regions").get(r["slug"])
    return {"photo": v} if isinstance(v, str) else (v if isinstance(v, dict) else {})

def region_ph(r):
    """The picture strip on a region card: its photo (content/media.json
       "regions", by slug), or the studio card's gradient until one is there."""
    x = _region_media(r); src = media_url(x.get("photo"))
    if not src:
        return '<div class="ph" aria-hidden="true"></div>'
    # The card is a link named by its heading, so the photo is decoration.
    return f'<div class="ph ph-img"><img src="{src}" alt=""{focus_style(x)} loading="lazy" decoding="async"></div>'

def page_areas():
    # One card per region (REGIONS), like the studio cards on /locations/; the
    # region's town pages sit under it as chips (Julia, 14 Dec 2026: the page
    # was "objectively the worst"). A town page in no region joins the card of
    # the studio it points at.
    cards = []
    for r in REGIONS:
        l = next(x for x in LOCS if x["id"] == r["studio"])
        status = (f"Studio in {l['name']}" if r["inside"]
                  else "Hands-on training coming soon. Start the theory now.")
        towns = [_AREA_BY_CITY[c] for c in r["areas"]]
        towns += [x for x in AREAS if x[0] not in REGION_OF and r["slug"] == "toronto"]
        chips = "".join(f'<a class="achip" href="{p}">{E(c)}</a>' for c, _, p in towns)
        cards.append(f'<div class="acard"><a class="lcard" href="{region_path(r)}">{region_ph(r)}'
                     f'<div class="bd"><p class="eyebrow">{E(r["region"])}</p><h2>{E(r["title"])}</h2>'
                     f'<p>{E(status)}</p></div></a>'
                     + (f'<div class="achips">{chips}</div>' if chips else "") + '</div>')
    first = REGIONS[0]["title"]
    return ("/areas-served/", f"Areas Served | {SITE['short']}",
            f"Beauty courses across Niagara, Hamilton, Toronto, York and Peel: studios, workshops and pop-ups.",
            f'<div class="wrap pad"><p class="eyebrow">Areas served</p>'
            f'<h1 style="margin-bottom:.7rem">Where we teach</h1>'
            f'<p class="lede" style="margin-bottom:1.4rem">Pick your area to see courses, upcoming workshops and hands-on training near you.</p>'
            f'<div class="lcards acards">{"".join(cards)}</div>'
            f'<div class="card" style="margin-top:1.6rem"><h2 style="margin-bottom:.4rem">Don\'t see your town?</h2>'
            f'<p style="color:var(--ink-2)">We\'re adding pop-ups at local salons. Tell us where you\'d like one, '
            f'or suggest a salon that could host.</p>'
            f'<div style="display:flex;flex-wrap:wrap;gap:.8rem;margin-top:.8rem">'
            f'<a class="btn btn-p" href="/contact/?popup=my%20area#ask">Request a pop-up</a>'
            f'<a class="btn btn-o" href="/contact/?host=my%20area#ask">Suggest a host</a></div></div>'
            '</div>')

def page_contact():
    rows = "".join(f'<div><dt>{E(l["name"])}</dt><dd style="font-size:.86rem">{E(loc_addr(l))}</dd></div>'
                   for l in OPEN if l["id"] not in UNLISTED_STUDIOS)
    # A question goes to the Worker (worker/enquiries.js), which keeps it and
    # has every administrator emailed. Only what answering needs is asked for.
    # The empty "website" field is for robots: people never see it, and a form
    # that comes back with it filled in is thanked and dropped.
    options = "".join(f'<option value="{E(c["id"])}">{E(c["name"])}</option>'
                      for c in sorted(COURSES, key=lambda c: c["name"].lower()))
    # Optional, for the ROI sheet: answers the visits a link cannot explain.
    # The same list Stripe's page asks (worker/channel.js HEARD).
    heard = "".join(f'<option value="{v}">{E(l)}</option>' for v, l in HEARD)
    fld = _fld
    return ("/contact/", f"Contact | {SITE['short']}", "Get in touch about courses and enrolment.",
      f"""<div class="wrap pad"><div class="two"><div class="stack"><div class="card">
      <p class="eyebrow">Get in touch</p><h1 style="margin-bottom:.8rem">Contact</h1>
      <p class="lede">Ask about any course, or arrange a call.</p><hr class="r">
      <dl class="specs q"><div><dt>Phone</dt><dd>{TEL}</dd></div>
      <div><dt>Email</dt><dd style="font-size:.84rem">{E(SITE['email'])}</dd></div>{rows}</dl>
      </div>
      <div class="card" id="ask">
        <h2 style="margin-bottom:.4rem">Ask a question</h2>
        <p style="margin:0 0 .9rem">Write to us here and we will answer by email.</p>
        <p class="co-msg" data-msg hidden></p>
        <form data-form="ask" novalidate>
          {fld("Your name", "ask-name", "text", "name", ' required maxlength="120"')}
          {fld("Email", "ask-email", "email", "email", ' required maxlength="254"')}
          {fld("Phone (optional)", "ask-phone", "tel", "tel", ' maxlength="40"')}
          <label class="fld"><span>Course (optional)</span><select id="ask-course">
            <option value="">Not sure yet, or more than one</option>{options}</select></label>
          <label class="fld"><span>Your question</span><textarea id="ask-message" required maxlength="2000"></textarea></label>
          <label class="fld"><span>How did you hear about us? (optional)</span><select id="ask-heard">
            <option value="">Choose one</option>{heard}</select></label>
          <label class="hp" aria-hidden="true">Leave this empty <input id="ask-website" type="text" tabindex="-1" autocomplete="off"></label>
          <button class="btn btn-p" type="submit">Send my question</button>
        </form>
        <noscript><p class="fine">The form needs JavaScript. Call or email us instead.</p></noscript>
        <p class="fine">We use these details only to answer your question. More in our
          <a href="/privacy/">privacy policy</a>.</p>
      </div></div>{booking_rail()}</div></div>
      <script src="/ask.js" defer></script>""")


# ---------------------------------------------------------------- scholarship
# Archived 6 Dec 2026 (Julia): applications closed 30 Nov, so the page is no
# longer built and /scholarship/ redirects to /courses/ (content/redirects.csv).
# Kept here to bring back for a future round.
# The Lily Mather Scholarship (11 Nov 2026). The application goes to the
# Worker (worker/scholarship.js): kept with NAE's records, every administrator
# emailed, a receipt to the applicant, and - if they choose a password - an
# account made in the same step. The wording on this page - the paragraph
# about Lily, who can apply, and the questions - is the final copy agreed
# with the scholarship's sponsor ('Final Copy Lily Scholarship', 11 Nov 2026);
# it is not to be reworded here. Kalleigh asked for the paragraph about Lily
# and the details to be on the page (email, 14 Nov 2026). No photograph of
# Lily, at the family's request: the pink lily is the picture the family sent.
SCHOLARSHIP_QS = [
  ("q1", "1. Tell us about yourself and your beauty career dream.", True,
   "What draws you to beauty? What would you like to learn or achieve? You may share a new idea, an existing business or a fresh start you hope to make."),
  ("q2", "2. How would you use the $5,000 training scholarship?", True,
   "Which beauty courses or skills interest you most, and why? Explain how they would support your goals. It is okay if you need help choosing courses."),
  ("q3", "3. How could this opportunity change your life?", True,
   "Tell us what the training could make possible for you, your family or your community. You may describe barriers you face, but private or difficult experiences are not required."),
  ("q4", "4. What would your next steps be after training?", True,
   "For example, would you seek work, offer a new service or start a business? Tell us how you hope to put your skills into practice."),
  ("q5", "5. Is there anything else you would like us to know?", False,
   "You may mention experience, support that would help you attend training, or anything important to your application."),
]
SCHOLARSHIP_EXPERIENCE = ["New to beauty", "Some beauty training", "Working in beauty now", "Run my own beauty business"]
SCHOLARSHIP_HEARD = ["Instagram", "Facebook", "TikTok", "Google search", "A friend or family member",
  "A current or past NAE Inc. student", "Cosmetic Brands of North America", "Other"]

def page_scholarship():
    fld = _fld
    studios = "".join(f'<option value="{E(l["id"])}">{E(l["name"])}</option>' for l in OPEN)
    courses = "".join(
        f'<label class="agree sch-c"><input type="checkbox" name="sch-course" value="{E(c["id"])}"><span>{E(c["name"])}</span></label>'
        for c in sorted(COURSES, key=lambda c: c["name"].lower()))
    opts = lambda xs: "".join(f'<option>{E(x)}</option>' for x in xs)
    qs = "".join(
        f'''<label class="fld sch-q"><span>{E(label)}{"" if req else " (optional)"}</span>
          <small class="sch-hint">{E(hint)}</small>
          <textarea id="sch-{qid}"{" required" if req else ""} maxlength="4000" rows="5"></textarea></label>'''
        for qid, label, req, hint in SCHOLARSHIP_QS)
    return ("/scholarship/", f"The Lily Mather Scholarship | {SITE['short']}",
      "The Lily Mather Scholarship, in loving memory of Lily: $5,000 toward beauty training with NAE. Apply by November 30, 2026.",
      f"""<div class="wrap pad"><div class="sch">
      <div class="card sch-intro">
        <p class="eyebrow">Scholarship</p>
        <h1 style="margin-bottom:.6rem">The Lily Mather Scholarship</h1>
        <p class="lede">$5,000 toward beauty training</p>
        <div class="sch-lily">
          <img src="/media/scholarship/pink-lily.jpg" alt="A bright pink lily in bloom" width="859" height="681" loading="lazy" decoding="async">
          <div>
            <h2 class="sch-h" style="border:0;padding:0;margin:0 0 .5rem">In loving memory of Lily</h2>
            <p>Lily Helen Mather passed away on September 23, 2026, at the age of 16. A much-loved daughter, sister and
              granddaughter, she is remembered with love by her family and those who knew her. She was fiercely intelligent
              with a warmth, compassion and strength that made people gravitate toward her.</p>
            <p>Lily loved bright pink flowers and everything beauty. Lily was a certified nail technician and loved nail art,
              specializing in portraits. Her creativity and art were showcased in her nails, make up artistry and paintings.
              She loved brows, lashes and making all who surrounded her feel beautiful. This scholarship is meant to pass on
              her love of the beauty industry and making every person she encountered feel empowered.</p>
          </div>
        </div>
        <h2 class="sch-h">A new opportunity in her honour</h2>
        <p>Created in Lily's memory, this scholarship offers $5,000 toward beauty training through the National Association
          of Estheticians. Its purpose is to help another girl or woman develop skills, build confidence and take a meaningful
          step toward the future she hopes for.</p>
        <h2 class="sch-h">Who can apply?</h2>
        <p>Girls and women of any age, race and location are welcome to apply. You may be employed or unemployed, live with
          family or independently, and have children or no children. Whether you are exploring a new career or developing an
          existing beauty business, we would love to hear your goals.</p>
        <p>Applying is simple: tell us about yourself, your beauty career goals and how you would use the scholarship. Answer
          in your own words. Share only the personal details you feel comfortable sharing.</p>
        <dl class="specs q" style="margin-top:1rem"><div><dt>Award</dt><dd>$5,000 toward NAE courses</dd></div>
          <div><dt>Apply by</dt><dd>November 30, 2026</dd></div>
          <div class="sch-wide"><dt>How to apply</dt><dd>Please fill out the application below by November 30</dd></div></dl>
        <p class="fine" style="margin-top:.8rem">It takes about 15 minutes. Your answers are saved on this device as you type,
          so you can come back to finish. Questions? <a href="/contact/">Contact us</a> or call {TEL}.</p>
      </div>

      <div class="card" id="apply">
        <p class="co-msg" data-msg hidden></p>
        <div data-closed hidden><h2>Applications have closed</h2>
          <p>Applications closed on November 30, 2026. Thank you for your interest.</p></div>
        <form data-form="scholarship" novalidate>
          <h2 class="sch-h">About you</h2>
          <div class="sch-2">
            {fld("Full name", "sch-name", "text", "name", ' required maxlength="120"')}
            {fld("Email address", "sch-email", "email", "email", ' required maxlength="254"')}
            {fld("Phone number (optional)", "sch-phone", "tel", "tel", ' maxlength="40"')}
            {fld("City / region and country", "sch-place", "text", "address-level2", ' required maxlength="160" placeholder="e.g. St. Catharines, ON, Canada"')}
            {fld("Business name, if any (optional)", "sch-business", "text", "organization", ' maxlength="160"')}
            {fld("Website or social media (optional)", "sch-web", "text", "url", ' maxlength="300" placeholder="e.g. @yourname"')}
          </div>

          <h2 class="sch-h">Your interests <small>(optional, but it helps us plan)</small></h2>
          <div class="sch-2">
            <label class="fld"><span>Studio you would most like to train at</span><select id="sch-studio">
              <option value="">Choose one</option>{studios}<option value="unsure">Not sure yet</option></select></label>
            <label class="fld"><span>Your experience so far</span><select id="sch-experience">
              <option value="">Choose one</option>{opts(SCHOLARSHIP_EXPERIENCE)}</select></label>
            <label class="fld"><span>How did you hear about the scholarship?</span><select id="sch-heard">
              <option value="">Choose one</option>{opts(SCHOLARSHIP_HEARD)}</select></label>
          </div>
          <details class="sch-courses"><summary>Courses that interest you <small>(tick any)</small></summary>
            <div class="sch-grid">{courses}</div></details>

          <h2 class="sch-h">Your application</h2>
          {qs}

          <h2 class="sch-h">Declaration</h2>
          <label class="agree"><input type="checkbox" id="sch-declared" required>
            <span><strong>Applicant declaration:</strong> I confirm that the information I have provided is accurate to the best
            of my knowledge. I understand that applying does not guarantee an award. I agree to be contacted about my
            application. Any permission to publish my story or photograph will be requested separately.</span></label>
          <div class="sch-2">
            {fld("Applicant name / signature (type your full name)", "sch-signature", "text", "name", ' required maxlength="120"')}
            <label class="fld"><span>Date</span><input id="sch-date" type="text" readonly tabindex="-1" aria-readonly="true"></label>
          </div>

          <div class="sch-acct" data-acct>
            <h2 class="sch-h">Your NAE account <small>(optional)</small></h2>
            <p class="fine" style="margin:0 0 .6rem">Choose a password and we will make your free NAE account with your application,
              so you can sign in, see course details and hear about your application in one place. Leave it empty to skip.</p>
            {fld("Password &mdash; at least 12 characters", "sch-password", "password", "new-password", ' minlength="12" maxlength="200"')}
            <p class="fine" style="margin:-.3rem 0 .4rem">Making an account means you agree to the
              <a href="/terms/" target="_blank" rel="noopener">Terms</a> and <a href="/privacy/" target="_blank" rel="noopener">Privacy Policy</a>.</p>
          </div>
          <p class="fine" data-signed hidden style="margin:.2rem 0 .8rem"></p>

          <label class="agree"><input type="checkbox" id="sch-marketing">
            <span>Email me NAE news, offers and future scholarships. I can unsubscribe at any time.</span></label>
          <label class="hp" aria-hidden="true">Leave this empty <input id="sch-website" type="text" tabindex="-1" autocomplete="off"></label>
          <button class="btn btn-p sch-go" type="submit">Submit my application</button>
        </form>
        <noscript><p class="fine">The application needs JavaScript. Please email {E(SITE['email'])} or call {TEL} instead.</p></noscript>
        <p class="fine">We use your application to consider you for the scholarship and to contact you about it, and keep it with
          NAE's records. More in our <a href="/privacy/">privacy policy</a>.</p>
      </div>
      </div></div>
      <script src="/scholarship.js" defer></script>""")

# ---------------------------------------------------------------- careers
# Careers (16 Dec 2026, Julia): the open postings, kept in content/careers.json
# so one can be added, changed or taken down (open: false) without touching
# code, and the instructor application, in two versions:
#   /careers/apply/         somebody applying straight from the site
#   /careers/apply/indeed/  somebody who applied on Indeed: we have their
#                           resume and name, so the wording says so and no
#                           resume is asked for. ?name= fills the name in.
# The questions are the ones every candidate in the Fall 2026 round was asked
# on the first-stage call: the course list one course at a time (the 28 Aug
# runsheet), the hiring playbook's requirements, where and when they can teach,
# and the contract arrangement. Every question is required. Not asked, on
# purpose (Ontario Human Rights Code, OHRC guide on application forms): age,
# origin, citizenship or work permits, languages, health, family, and the name
# of the school they trained at (asked after an offer, if at all). Answers go to
# the Worker (worker/instructors.js). Linked from the footer, not the menus.
CAREERS = json.load(open(os.path.join(os.path.dirname(HERE), "content", "careers.json"), encoding="utf-8"))
OPEN_POSTINGS = [p for p in CAREERS["postings"] if p.get("open")]
for _p in CAREERS["postings"]:
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", _p["id"]):
        raise SystemExit(f'content/careers.json: posting id {_p["id"]!r} must be lowercase words joined by hyphens')
TEACH_LEVELS = [("now", "Now"), ("prep", "With prep"), ("learn", "Would learn"), ("no", "No")]
TEACH_YEARS = ["Under 2 years", "2 to 5 years", "5 to 10 years", "Over 10 years"]
TEACH_TAUGHT = ["No, not yet", "Yes, one-on-one or in a salon", "Yes, at a school or college"]
TEACH_HOURS = ["Under 5 hours", "5 to 10 hours", "10 to 20 hours", "Over 20 hours"]
TEACH_NOTICE = ["A few days", "About a week", "Two weeks or more"]
TEACH_NONCOMPETE = ["No", "Yes", "Not sure"]
# The pop-up role is taught in the applicant's own salon (Julia, 16 Dec 2026:
# the Indeed posting's "Your space" and "How to apply"). worker/instructors.js
# keeps the same lists.
SALON_ROLES = [p["id"] for p in CAREERS["postings"] if p.get("salon")]
SALON_SPACE = ["A commercial suite", "A home-based salon with a separate business entrance", "Neither yet"]
SALON_PHU = ["Yes", "In progress", "No"]
SALON_INSURANCE = ["Yes", "Not yet, but I would get it", "No"]
SALON_PHU_Q = "Is your salon registered with your local Public Health Unit as a Personal Service Setting?"
PROVINCES = ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"]
# The diploma question is about the applicant, not NAE: compliance.ALLOW lets
# exactly this sentence (and the posting requirement) through.
DIPLOMA_Q = "Do you have a diploma in esthetics or cosmetology from a college, in Canada or elsewhere?"

def _choice(name, label, options, kind="radio"):
    """A question answered by one (radio) or more (checkbox) of a few options.
       options: (value, text) pairs."""
    opts = "".join(f'<label class="tch-opt"><input type="{kind}" name="{name}" value="{E(v)}"><span>{E(t)}</span></label>'
                   for v, t in options)
    return (f'<fieldset class="tch-q" id="tch-{name}"><legend>{label}</legend>'
            f'<div class="tch-opts">{opts}</div></fieldset>')

def _posting_facts(p):
    return (f'<dl class="specs q" style="margin-top:1rem"><div><dt>Type</dt><dd>{E(p["type"])}</dd></div>'
            f'<div><dt>Where</dt><dd>{E(p["location"])}</dd></div><div><dt>Pay</dt><dd>{E(p["pay"])}</dd></div></dl>')

def _hiring_notes():
    vacancy = f'{E(CAREERS["vacancy"])} ' if OPEN_POSTINGS else ""
    return (f'<p class="fine">{vacancy}{E(CAREERS["ai"])} Need an accommodation to apply? '
            f'Email <a href="mailto:{E(SITE["email"])}">{E(SITE["email"])}</a> and we will arrange it.</p>')

def page_careers():
    cards = "".join(
        f'<article class="card"><h2 style="margin:0 0 .3rem"><a href="/careers/{E(p["id"])}/">{E(p["title"])}</a></h2>'
        f'<p class="fine" style="margin:0 0 .5rem">{E(p["type"])} &middot; {E(p["location"])} &middot; {E(p["pay"])}</p>'
        f'<p style="margin:0 0 .8rem">{E(p["summary"])}</p>'
        f'<a class="btn btn-p" href="/careers/apply/?role={E(p["id"])}">Apply</a> '
        f'<a class="btn btn-line" href="/careers/{E(p["id"])}/">Details</a></article>'
        for p in OPEN_POSTINGS) or (
        '<div class="card"><p>We have no openings right now. You are welcome to '
        '<a href="/careers/apply/">send an application</a> for future classes.</p></div>')
    return ("/careers/", f"Careers | {SITE['short']}",
      "Teach beauty courses with NAE: part-time instructor openings at our studios and in your own salon.",
      f"""<div class="wrap pad"><div class="sch">
      <div class="card sch-intro"><p class="eyebrow">Careers</p><h1 style="margin-bottom:.6rem">Teach with us</h1>
        <p class="lede">{E(CAREERS["intro"])}</p>
        <h2 class="sch-h">What we look for</h2><ul>{"".join(f"<li>{E(n)}</li>" for n in CAREERS["needs"])}</ul>
        {_hiring_notes()}</div>
      {cards}</div></div>""")

def _posting_description(blocks):
    """A posting copied word for word from Indeed (Julia, 16 Dec 2026: "add the
       open position exactly how it's posted on indeed"). Blocks, in order:
       h (section heading), sub (smaller heading), p (paragraph; a newline is a
       line break), ul (list)."""
    out = []
    for b in blocks:
        if "h" in b:
            out.append(f'<h2 class="sch-h" data-asis>{E(b["h"])}</h2>')
        elif "sub" in b:
            out.append(f'<h3 data-asis style="margin:.9rem 0 .2rem;font-size:1rem">{E(b["sub"])}</h3>')
        elif "p" in b:
            out.append(f'<p>{"<br>".join(E(x) for x in b["p"].split(chr(10)))}</p>')
        elif "ul" in b:
            out.append(f'<ul>{"".join(f"<li>{E(x)}</li>" for x in b["ul"])}</ul>')
    return "".join(out)

def page_posting(p):
    if p.get("description"):
        perks = f'<p class="fine" style="margin:.6rem 0 0">{E(p["perks"])}</p>' if p.get("perks") else ""
        return (f"/careers/{p['id']}/", f"{p['title']} | Careers | {SITE['short']}", p["summary"],
          f"""<div class="wrap pad"><div class="sch"><div class="card sch-intro">
            <p class="eyebrow"><a href="/careers/">Careers</a></p><h1 style="margin-bottom:.6rem">{E(p["title"])}</h1>
            {_posting_facts(p)}{perks}
            <p style="margin-top:1.2rem"><a class="btn btn-p" href="/careers/apply/?role={E(p["id"])}">Apply for this role</a></p>
            <h2 class="sch-h" data-asis>Full job description</h2>
            {_posting_description(p["description"])}
            {_hiring_notes()}
            <a class="btn btn-p" href="/careers/apply/?role={E(p["id"])}">Apply for this role</a>
          </div></div></div>""")
    return (f"/careers/{p['id']}/", f"{p['title']} | Careers | {SITE['short']}", p["summary"],
      f"""<div class="wrap pad"><div class="sch"><div class="card sch-intro">
        <p class="eyebrow"><a href="/careers/">Careers</a></p><h1 style="margin-bottom:.6rem">{E(p["title"])}</h1>
        <p class="lede">{E(p["summary"])}</p>{_posting_facts(p)}
        <h2 class="sch-h">The work</h2><ul>{"".join(f"<li>{E(w)}</li>" for w in p["work"])}</ul>
        <h2 class="sch-h">What we look for</h2><ul>{"".join(f"<li>{E(n)}</li>" for n in CAREERS["needs"])}</ul>
        {_hiring_notes()}
        <a class="btn btn-p" href="/careers/apply/?role={E(p["id"])}">Apply for this role</a>
      </div></div></div>""")

def tch_thumb(c):
    src, _ = course_photo(c)
    return f'<img class="tch-thumb" src="{src}" alt="" loading="lazy" decoding="async">' if src else '<span class="tch-thumb" aria-hidden="true"></span>'

def page_apply(indeed=False):
    fld = _fld
    yn = [("yes", "Yes"), ("no", "No")]
    sel = lambda id_, label, xs, first="Choose one": (f'<label class="fld"><span>{label}</span><select id="tch-{id_}">'
                                  + (f'<option value="">{first}</option>' if first else "")
                                  + "".join(f'<option value="{E(v)}">{E(t)}</option>' for v, t in xs) + '</select></label>')
    pairs = lambda xs: [(x, x) for x in xs]
    studios = [(l["id"], l["name"]) for l in OPEN if l["id"] not in UNLISTED_STUDIOS]
    roles = [(p["id"], p["title"]) for p in OPEN_POSTINGS] + [("general", "Any instructor role")]
    groups = []
    for k, label in SUBJECTS:
        cs = [c for c in COURSES if c["subject"] == k]
        if not cs:
            continue
        rows = "".join(
            f'<div class="tch-row" role="radiogroup" aria-label="{E(c["name"])}">'
            f'<span class="tch-name">{tch_thumb(c)}{E(c["name"])}</span><span class="tch-seg">'
            + "".join(f'<label><input type="radio" name="c-{E(c["id"])}" value="{v}"{" checked" if v == "no" else ""}>'
                      f'<span>{t}</span></label>' for v, t in TEACH_LEVELS)
            + '</span></div>' for c in cs)
        groups.append(f'<div class="tch-group"><h3>{E(label)}</h3>{rows}</div>')
    if indeed:
        path, title = "/careers/apply/indeed/", "Your application: next step"
        lede = ("Thank you for applying through Indeed. We have your resume, so this covers only what it doesn't: "
                "how to reach you, where and when you can teach, and the courses you can teach. It takes about 5 minutes, "
                "and it replaces the routine questions we would otherwise ask on a call.")
        resume = ""
    else:
        path, title = "/careers/apply/", "Apply to teach"
        lede = ("Tell us about your training, where and when you can teach, and the courses you can teach. "
                "It takes about 5 minutes.")
        resume = f"""<h2 class="sch-h">Your resume</h2>
          {fld("Link to your resume, portfolio or LinkedIn", "tch-link", "text", "url", ' maxlength="300"')}
          <label class="agree"><input type="checkbox" id="tch-resumeByEmail"><span>I don't have a link. I will reply to
            your confirmation email with my resume attached.</span></label>"""
    # The link itself comes from the Worker's answer, and only when the
    # application can teach two courses in two subjects (instructors.js).
    book_step = ('''
            <li data-book hidden><strong>Book a call.</strong> Pick a time that suits you for a short call with us.
              <a class="btn btn-p" href="#" target="_blank" rel="noopener">Book a call</a></li>'''
                 if CAREERS.get("booking") else "")
    return (path, f"{title} | Careers | {SITE['short']}",
      "Apply to teach beauty courses with NAE: part-time, independent contract work at our studios or in your own salon.",
      f"""<div class="wrap pad"><div class="sch">
      <div class="card sch-intro">
        <p class="eyebrow"><a href="/careers/">Careers</a></p>
        <h1 style="margin-bottom:.6rem">{title}</h1>
        <p class="lede">{lede}</p>
        <dl class="specs q" style="margin-top:1rem">
          <div class="sch-wide"><dt>The work</dt><dd>Students do the theory online at their own pace. You answer their
            questions in a group chat, then teach the practical in person, in blocks of up to 6 hours.</dd></div>
          <div class="sch-wide"><dt>The arrangement</dt><dd>Part-time, independent contract work. You set your teaching
            times with us and bill your hours.</dd></div>
        </dl>
      </div>

      <div class="card" id="apply" data-source="{"indeed" if indeed else "site"}" data-salon-roles="{E(",".join(SALON_ROLES))}">
        <p class="co-msg" data-msg hidden></p>
        <form data-form="teach" novalidate>
          <h2 class="sch-h">About you</h2>
          {sel("role", "Which role are you applying for?", roles)}
          <div class="sch-2">
            {fld("Full name", "tch-name", "text", "name", ' required maxlength="120"')}
            {fld("Email address", "tch-email", "email", "email", ' required maxlength="254"')}
            {fld("Phone number", "tch-phone", "tel", "tel", ' required maxlength="40"')}
          </div>
          {fld("Street address, with unit first (e.g. 701-5 Concorde Pl)", "tch-street", "text", "street-address", ' required maxlength="160"')}
          <div class="sch-3">
            {fld("City", "tch-city", "text", "address-level2", ' required maxlength="80"')}
            {sel("province", "Province", pairs(PROVINCES), first="").replace('<option value="ON">', '<option value="ON" selected>')}
            {fld("Postal code", "tch-postal", "text", "postal-code", ' required maxlength="7" placeholder="A1A 1A1"')}
          </div>

          <h2 class="sch-h">Training and experience</h2>
          {_choice("diploma", DIPLOMA_Q, yn)}
          {fld("What did you complete, and when?", "tch-trained", "text", "", ' required maxlength="300" placeholder="e.g. Esthetics, 2-year program, 2019"')}
          <div class="sch-2">
            {sel("years", "How long have you worked in beauty?", pairs(TEACH_YEARS))}
            {sel("taught", "Have you taught or trained others before?", pairs(TEACH_TAUGHT))}
          </div>
          <div data-if-taught hidden>{fld("Where have you taught, and for how long?", "tch-taughtWhere", "text", "", ' maxlength="300"')}</div>
          {_choice("clients", "Have you worked on at least 30 clients?", yn)}

          <h2 class="sch-h" id="tch-courses">Courses you can teach</h2>
          <p class="sch-hint">For each course, choose <strong>Now</strong> if you could teach it tomorrow,
            <strong>With prep</strong> if you need some lead time, or <strong>Would learn</strong> if you would
            like to be trained in it. Leave the rest on <strong>No</strong>.</p>
          {"".join(groups)}

          <h2 class="sch-h">Where and when</h2>
          <div data-if-studios>{_choice("studios", "Which studios could you teach at?", studios, "checkbox")}</div>
          <div data-if-salon hidden>
            <p class="sch-hint">This role is taught in your own salon, so these questions are about your space.</p>
            <div class="sch-2">
              {fld("Which city or town is your salon in?", "tch-salonCity", "text", "", ' maxlength="80"')}
              {fld("Your desired rate of pay, per hour", "tch-rate", "text", "", ' maxlength="40" placeholder="e.g. $30 an hour"')}
            </div>
            {fld("Your salon's Google Maps link", "tch-maps", "url", "", ' maxlength="300" placeholder="https://maps.app.goo.gl/..."')}
            {fld("Your salon's Instagram or other social handle (write none if you don't have one)", "tch-social", "text", "", ' maxlength="120" placeholder="e.g. @yoursalon"')}
            {_choice("space", "What kind of space is it?", pairs(SALON_SPACE))}
            {_choice("phu", SALON_PHU_Q, pairs(SALON_PHU))}
            {_choice("insurance", "Do you have commercial general liability and professional insurance that covers students and guests?", pairs(SALON_INSURANCE))}
            {_choice("stations", "Do you have at least 2 treatment beds or stations, so you can teach 2 students at once?", yn)}
            {_choice("facilities", "Does your space have an on-site washroom or sink, and accessible parking?", yn)}
          </div>
          <div class="sch-2">
            {sel("hours", "Hours a week you could teach", pairs(TEACH_HOURS))}
            {sel("notice", "Notice you need for class dates", pairs(TEACH_NOTICE))}
          </div>
          {fld("Days or times you can't teach (write none if any time works)", "tch-unavailable", "text", "", ' required maxlength="300" placeholder="e.g. Tuesdays and Wednesdays after 3 PM"')}
          {_choice("blocks", "Practical classes can run up to 6 hours in a day. Does that work for you?", yn)}

          <h2 class="sch-h">The arrangement</h2>
          {_choice("contractor", "This is part-time, independent contract work: you bill your hours. Does that work for you?", yn)}
          {_choice("format", "You would answer students' theory questions in a group chat and teach practicals in person. Does that work for you?", yn)}
          {_choice("noncompete", "Does an agreement with a current employer stop you from teaching elsewhere?", pairs(TEACH_NONCOMPETE))}
          {resume}

          <label class="agree"><input type="checkbox" id="tch-marketing">
            <span>Email me NAE course news and offers. I can unsubscribe at any time. (Optional, and it has no effect on your application.)</span></label>
          <label class="hp" aria-hidden="true">Leave this empty <input id="tch-website" type="text" tabindex="-1" autocomplete="off"></label>
          <button class="btn btn-p sch-go" type="submit">Send my application</button>
        </form>
        <div class="tch-next" data-next hidden>
          <h2 class="sch-h">Next steps</h2>
          <ol class="tch-steps">{book_step}
            <li><strong>Make your NAE account with Google.</strong> Choose the Google account with the email
              you applied with. If we work together, we switch this same account on for teaching, so you
              will not need another one.
              <a class="btn-google" href="/api/auth/google/start">{GOOGLE_G}<span>Continue with Google</span></a></li>
          </ol>
        </div>
        <noscript><p class="fine">The application needs JavaScript. Please email {E(SITE['email'])} instead.</p></noscript>
        {_hiring_notes()}
        <p class="fine">We use your answers only to consider you for teaching with NAE, and delete them after a year.
          More in our <a href="/privacy/">privacy policy</a>.</p>
      </div>
      </div></div>
      <script src="/teach.js" defer></script>""")

def write_careers():
    """The postings the Worker accepts on an application (worker/instructors.js)."""
    with open(os.path.join(HERE, "..", "worker", "careers.json"), "w", encoding="utf-8") as f:
        json.dump({"roles": {p["id"]: p["title"] for p in CAREERS["postings"]},
                   "booking": CAREERS.get("booking") or "",
                   "salonRoles": SALON_ROLES,
                   "subjects": {c["id"]: c["subject"] for c in COURSES}}, f, indent=2)
    return len(OPEN_POSTINGS)

# ---------------------------------------------------------------- staff: test purchase
# Everything after a payment, without Stripe (worker/simulate.js): for staff to
# see what a student sees. Administrators only (the Worker checks); not linked
# from anywhere, and kept out of search.
def page_test_purchase():
    fld = _fld
    courses = "".join(f'<option value="{E(c["id"])}">{E(c["name"])} ({money(c["price"])})</option>'
                      for c in sorted(COURSES, key=lambda c: c["name"].lower()) if sellable_online(c))
    studios = "".join(f'<option value="{E(l["id"])}">{E(l["name"])}</option>' for l in OPEN)
    bf_opts = "".join(f'<option value="{E(o["id"])}">{E(o["title"])}, {E(_class_when(o)[0])}, '
                      f'{E(_LOC_BY_ID[o["locations"][0]]["name"])} ({money(o["price"])})</option>' for o in class_offers())
    return ("/account/test-purchase/", f"Test purchase (staff) | {SITE['short']}",
      "Staff tool: see what a student sees after paying, without a payment.",
      f"""<div class="wrap pad"><div class="sch"><div class="card" id="tp">
      <p class="eyebrow">Staff only</p><h1 style="margin-bottom:.6rem">Test purchase</h1>
      <p>Runs everything that happens after a student pays, without Stripe: the enrolment, the student's confirmation
        email, the course in their account, the administrators' alert and the lead. Every email says
        <strong>[Test]</strong> and no money moves. Live checkout is not touched.</p>
      <p class="fine">You must be signed in on this site with an administrator account.</p>
      <p class="co-msg" data-msg hidden></p>
      <form data-form="tp" novalidate>
        <div class="sch-2">
          {fld("Student email", "tp-email", "email", "off", ' required value="jules@juleshq.ca"')}
          {fld("Student name", "tp-name", "text", "off", ' value="Jules TEST" maxlength="120"')}
          <label class="fld"><span>Course</span><select id="tp-course" required><option value="">Choose a course</option>{courses}</select></label>
          <label class="fld"><span>Studio</span><select id="tp-studio"><option value="">Not chosen</option>{studios}</select></label>
          <label class="fld"><span>Or a prescheduled workshop (needs a studio)</span><select id="tp-offer"><option value="">No</option>{bf_opts}</select></label>
        </div>
        <label class="agree"><input type="checkbox" id="tp-kit"><span>With the kit (if the course has one)</span></label>
        <button class="btn btn-p" type="submit">Make a test purchase</button>
      </form>
      <div data-done hidden>
        <h2 class="sch-h">What to look at</h2>
        <ol>
          <li><a data-landing href="#">The page the student lands on after paying</a></li>
          <li>The student's inbox: the confirmation email (subject starts with [Test])</li>
          <li>Sign out, then sign in as the student on <a href="/account/">Account</a>: the course is under My courses
            (the student's email address has to be confirmed first)</li>
          <li>Your inbox and Kalleigh's: the New enrolment alert</li>
          <li>The apps: Leads, where the student shows as enrolled</li>
        </ol>
      </div>
      <hr class="r">
      <p class="fine" style="margin:0 0 .6rem">When you are done, remove every test purchase (the leads stay; mark them lost on the Leads board if you like).</p>
      <button class="btn" type="button" data-clear>Remove all test purchases</button>
      </div></div></div>
      <script src="/test-purchase.js" defer></script>""")

_BY_ID = {c["id"]: c for c in COURSES}

# ---------------------------------------------------------------- 12 days of Christmas
# The two deals of Kalleigh's 12 days that are not dated workshops
# (content/holiday.json): Day 1, an amount off every course, and Day 12, a set
# price for one course. Copied into worker/prices.json (worker/holiday.js
# charges it). A deal price must be below the course's regular price, since
# the page compares the two (Competition Act: a sale price against the
# ordinary price), and is never shown as "$X off $Y" with a Y the site doesn't charge.
HOLIDAY = json.load(open(os.path.join(ROOT, "content", "holiday.json"), encoding="utf-8"))
for _d in HOLIDAY["deals"]:
    if _d.get("courseId"):
        _c = _BY_ID.get(_d["courseId"])
        if not _c:
            raise SystemExit(f"holiday.json: {_d['id']} names a course that is not in the catalogue: {_d['courseId']}")
        if not 0 < _d["price"] < _c["price"]:
            raise SystemExit(f"holiday.json: {_d['id']} price {_d['price']} is not below {_c['name']}'s regular {_c['price']}")
    elif not _d.get("off", 0) > 0:
        raise SystemExit(f"holiday.json: {_d['id']} needs either courseId and price, or off")
    if not (_d.get("day") or _d.get("label")):
        raise SystemExit(f"holiday.json: {_d['id']} needs a day or a label")

def holiday_live(now=None):
    """Deals not over yet (the page and banner also hide them by the clock)."""
    now = now or datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    return [d for d in HOLIDAY["deals"] if d["ends"] > now]

def deal_tag(d):
    """What a deal is called on the page: its own label (the December Holiday
    Sale), or its day of the 12 days of Christmas."""
    return d.get("label") or f"12 days of Christmas, Day {d['day']}"

def holiday_lines():
    out, labelled = [], {}
    for d in holiday_live():
        if d.get("label"):
            # A labelled sale is one banner line, however many courses it covers.
            labelled.setdefault(d["label"], []).append(d)
            continue
        if d.get("courseId"):
            c = _BY_ID[d["courseId"]]
            text = (f"{deal_tag(d)}: {c['name']} for {money(d['price'])} "
                    f"(regular {money(c['price'])}), until {d['endsText']}.")
            short = f"{c['name']}: {money(d['price'])} until {_short_date(d['endsText'])}."
            href, cta = f"/courses/{c['slug']}/", "Enrol now"
        else:
            text = f"{deal_tag(d)}: {money(d['off'])} off every course, until {d['endsText']}."
            short = f"{money(d['off'])} off every course until {_short_date(d['endsText'])}."
            href, cta = "/courses/", "Browse courses"
        out.append((text, cta, href, d["starts"], d["ends"], short))
    for label, ds in labelled.items():
        saved = sorted({_BY_ID[d["courseId"]]["price"] - d["price"] for d in ds})
        span = money(saved[0]) if len(saved) == 1 else f"{money(saved[0])} to {money(saved[-1])}"
        text = f"{label}: save {span} on {len(ds)} courses, until {ds[0]['endsText']}."
        short = f"{label.replace('December ', '')}: save {span}, until {_short_date(ds[0]['endsText'])}."
        out.insert(0, (text, "See the sale", promo_classes(), min(d["starts"] for d in ds), max(d["ends"] for d in ds), short))
    return out

def holiday_block():
    """The undated deals at the top of /classes/, beside the dated workshops."""
    groups = {}
    for d in holiday_live():
        if d.get("courseId"):
            c = _BY_ID[d["courseId"]]
            body = (f'<h2>{E(c["name"])}</h2><p class="bf-price"><b class="tnum">{money(d["price"])}</b> <span>+ HST</span></p>'
                    f'<p class="bf-was">Regular {money(c["price"])}</p>'
                    + (f'<p class="bf-note">Book your own dates, or pick a dated workshop below.</p>' if d.get("label") else "")
                    + f'<a class="btn btn-p" href="/courses/{E(c["slug"])}/">Enrol now</a>')
        else:
            body = (f'<h2>{money(d["off"])} off every course</h2>'
                    f'<p class="bf-was">Taken off the course fee at checkout. Kits are priced as usual.</p>'
                    f'<a class="btn btn-p" href="/courses/">Browse courses</a>')
        when = (f'Until {E(d["endsText"])}' if d.get("label") else f'Day {d["day"]} &middot; until {E(d["endsText"])}')
        groups.setdefault(d.get("label") or "12 days of Christmas", []).append(f'<article class="card bf-card" data-from="{E(d["starts"])}" data-to="{E(d["ends"])}">'
                     f'<p class="bf-date">{when}</p>{body}'
                     f'<p class="bf-time">{E(d.get("where", ""))}</p></article>')
    if not groups:
        return ""
    return ("".join(f'<h2 class="sch-h" data-xmas-h>{E(h)}</h2><div class="bf-grid" data-xmas>{"".join(cs)}</div>'
                    # A labelled sale first, then the 12 days.
                    for h, cs in sorted(groups.items(), key=lambda g: g[0] == "12 days of Christmas")) +
            '<script>(function(){var n=new Date().toISOString();document.querySelectorAll("[data-xmas] [data-to]").forEach('
            'function(c){if(c.getAttribute("data-to")<=n||c.getAttribute("data-from")>n)c.remove();});'
            # A group whose deals are all over goes with its heading.
            'document.querySelectorAll("[data-xmas]").forEach(function(g){if(!g.children.length){'
            'var h=g.previousElementSibling;if(h&&h.hasAttribute("data-xmas-h"))h.remove();g.remove();}});})();</script>'
            '<h2 class="sch-h">Prescheduled workshops</h2>'
            '<p class="fine">Each dated workshop has its own price for that date, which can differ from the sale price above. '
            'Checkout charges exactly the price on the card you choose.</p>')

# ---------------------------------------------------------------- promo bar
# The bar above the header (replaced the Black Friday bar, Dec 2026). People who
# reach the site from an ad want to know two things: is this a real school, and
# how do I sign up. So the lines alternate between the two, and every number or
# name in them comes from the catalogue, never typed in, so they cannot drift
# from the rest of the site. No offer and no figure without a source (years in
# business, review rating, students trained wait for one: Julia, 6 Dec 2026). One line shows at a time and the next one fades in
# every 10 seconds; it stops on hover or focus, has a pause button (WCAG 2.2.2),
# and does not move at all for people who ask for reduced motion.
# Where the banner's sign-up links go: the open-classes page (Kalleigh's dates,
# page_classes) when the build has it, the course list when it does not, so the
# bar never links to a page that was not built, whichever change lands first.
def promo_classes():
    return "/classes/" if "page_classes" in globals() else "/courses/"

def promo_lines():
    listed = [l for l in OPEN if l["id"] not in UNLISTED_STUDIOS]
    studios = and_list(l["name"] for l in listed)
    PROMO_CLASSES = promo_classes()
    # In the order a visitor from social asks (Jules, 15 Dec 2026): is NAE
    # real, how does it work, then book. The founding year is Jules's (2019).
    # No students-trained count and no review rating until each has a source.
    # The "how it works" line uses the home page's wording (page_home).
    # Each line has a short form for phones (Jules, 18 Dec 2026: "be logical on the
    # amount of text in a banner on a mobile phone"): one glance, one line or two.
    return [
        ("Training beauty pros in Ontario since 2019, with instructors who work in their subject every day.", "Meet the team", "/our-team/",
         "Training beauty pros in Ontario since 2019."),
        (f"{len(listed)} studios you can visit: {studios}.", "Find a studio", "/locations/",
         f"Studios in {studios}."),
        (f"{len(COURSES)} hands-on courses, from {hours_span().replace('&ndash;', ' to ')} hours, with a trainer beside you.", "Browse courses", "/courses/",
         f"{len(COURSES)} hands-on beauty courses."),
        ("How it works: start with the theory, train hands-on with your trainer beside you, finish with a certificate of completion.", "See class dates", PROMO_CLASSES,
         "Theory, hands-on training, certificate."),
        ("Kits are always optional, never part of the course fee.", "See the courses", "/courses/",
         "Kits are always optional."),
        (f"Not sure which course fits? Talk to us: {TEL}.", "Book a call", SITE["booking"],
         "Not sure which course fits?"),
    ]

def _short_date(t):
    """'December 31' -> 'Dec 31', for the phone banner."""
    return re.sub(r"\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]+", r"\1", t)


def promo_id(text):
    """A short, stable name for a banner line in analytics (GA4 promotion_id):
       its first words, so a reworded line reads as a new one."""
    words = re.sub(r"<[^>]+>|&[a-z]+;", " ", text).lower()
    return "-".join(re.findall(r"[a-z0-9]+", words)[:5])

def promo_banner(path):
    if path.startswith("/account/"):
        return ""
    # 12 days of Christmas lines go first, each only inside its own window
    # (the script drops the rest before showing anything).
    lines = [(t, c, h, "", "", sh) for t, c, h, sh in promo_lines()]
    lines = holiday_lines() + lines
    items = "".join(
        f'<p class="promo-i" data-pid="{E(promo_id(text))}"{"" if i == 0 else " hidden"}'
        + (f' data-from="{E(a)}" data-to="{E(b)}"' if a else "") + f'><span class="promo-l">{text}</span>'
        f'<span class="promo-s">{short}</span> '
        f'<a href="{E(href)}"{" rel=\"noopener\"" if href.startswith("http") else ""}>{E(cta)}</a></p>'
        for i, (text, cta, href, a, b, short) in enumerate(lines))
    return (f'<div class="promo" role="region" aria-label="News from NAE"><div class="wrap">'
            f'<div class="promo-t" aria-live="off">{items}</div>'
            f'<button class="promo-p" type="button" aria-label="Pause messages" aria-pressed="false">&#10074;&#10074;</button>'
            f'</div></div>'
            '<script>(function(){var b=document.currentScript.previousElementSibling,now=new Date().toISOString();'
            'b.querySelectorAll(".promo-i[data-to]").forEach(function(p){if(p.getAttribute("data-to")<=now||p.getAttribute("data-from")>now)p.remove();});'
            'var it=b.querySelectorAll(".promo-i"),btn=b.querySelector(".promo-p"),n=0,held=false,off=false,seen={};'
            # GA4 promotion events (gtag is in the head when GA4 is on): each line
            # once per page view when it shows, and a click on its link.
            'function ga(e,p){if(typeof gtag==="function")gtag("event",e,{promotion_id:p.getAttribute("data-pid"),promotion_name:p.getAttribute("data-pid"),'
            'creative_slot:String([].indexOf.call(it,p))});}'
            'function shown(p){var k=p.getAttribute("data-pid");if(!seen[k]){seen[k]=1;ga("view_promotion",p);}}'
            'it.forEach(function(p,i){p.hidden=i>0;var a=p.querySelector("a");if(a)a.addEventListener("click",function(){ga("select_promotion",p);});});'
            'if(it.length)shown(it[0]);'
            'if(it.length<2||matchMedia("(prefers-reduced-motion: reduce)").matches){btn.remove();return;}'
            'function go(){if(held||off||document.hidden)return;it[n].hidden=true;n=(n+1)%it.length;it[n].hidden=false;shown(it[n]);}'
            'setInterval(go,10000);'
            'b.addEventListener("mouseenter",function(){held=true});b.addEventListener("mouseleave",function(){held=false});'
            'b.addEventListener("focusin",function(){held=true});b.addEventListener("focusout",function(){held=false});'
            'btn.addEventListener("click",function(){off=!off;btn.setAttribute("aria-pressed",off);'
            'btn.setAttribute("aria-label",off?"Play messages":"Pause messages");btn.innerHTML=off?"&#9654;":"&#10074;&#10074;";});'
            '})();</script>\n')

# ---------------------------------------------------------------- upcoming classes
# Dated classes from content/classes.json (Kalleigh's schedule, Dec 2026): the
# one list both this page and the booking timeslots read (worker/classes.json).
# A class without a studio or times yet stays in the file but is not shown,
# so nothing on the page is a guess. A class with Kalleigh's promo price is
# reserved right here at that price (class_offers, worker/blackfriday.js): the
# Worker charges exactly what the card shows and books the student into it.
# A class without one goes through the course's own checkout; the student
# then picks it from My courses.
CLASSES = json.load(open(os.path.join(ROOT, "content", "classes.json"), encoding="utf-8"))
_LOC_BY_ID = {l["id"]: l for l in LOCS}
for _k in CLASSES["classes"]:
    if _k["courseId"] not in _BY_ID:
        raise SystemExit(f"classes.json: {_k['id']} names a course that is not in the catalogue: {_k['courseId']}")
    if _k.get("studio") and _k["studio"] not in _LOC_BY_ID:
        raise SystemExit(f"classes.json: {_k['id']} names a studio that is not in locations.json: {_k['studio']}")

def class_ready(k):
    """Shown and bookable only once it has a studio and both times."""
    return bool(k.get("studio") and k.get("start") and k.get("end"))

def upcoming_classes(today=None):
    today = (today or datetime.date.today()).isoformat()
    return sorted((k for k in CLASSES["classes"] if class_ready(k) and (k.get("endDate") or k["date"]) >= today),
                  key=lambda k: (k["date"], k["start"]))

def _class_when(k):
    clock = lambda hm: f"{int(hm[:2]) % 12 or 12}:{hm[3:]} {'am' if int(hm[:2]) < 12 else 'pm'}"
    d = datetime.date.fromisoformat(k["date"])
    day = d.strftime("%A, %B ") + str(d.day)
    if k.get("endDate"):
        e = datetime.date.fromisoformat(k["endDate"])
        day = d.strftime("%B ") + str(d.day) + " to " + (str(e.day) if e.month == d.month else e.strftime("%B ") + str(e.day))
    return day, f"{clock(k['start'])} to {clock(k['end'])}"

# The 2-student minimum (Julia, 14 Dec 2026). The short line sits under each
# workshop's Reserve My Spot button (worker/workshops.js liveCards says the
# same); the full one is on /classes/ and, word for word, in the refund
# policy on the About page, so every enrolment email carries it.
MIN_SHORT = "Runs with at least 2 students."
MIN_FULL = ("Prescheduled workshops run with at least 2 students. If a workshop has fewer than 2 students "
            "3 days before it starts, we'll move you to the nearest date or studio for the same course and "
            "let you know by email. If the new date doesn't work for you, you can pick another date or get a full refund.")

def class_cards(classes, empty="No dated classes are open right now. New dates are added here as they are set."):
    """The workshop cards, as /classes/ shows them. Also on the regional pages,
       filtered to the studios near the region (worker/workshops.js liveCards
       swaps in the live list the same way)."""
    offers = {o["id"]: o for o in class_offers()}
    cards = []
    for k in classes:
        c = _BY_ID[k["courseId"]]
        day, time = _class_when(k)
        studio = _LOC_BY_ID[k["studio"]]["name"]
        o = offers.get(k["id"])
        if o:
            # Reserved here at the promo price (blackfriday.js), the price the
            # Worker charges; the studio is the class's own.
            kit = (f'<label class="agree"><input type="checkbox" data-kit><span>Add the kit '
                   f'(+{money(c["kitCost"])}, yours to keep)</span></label>') if c.get("hasKit") and c.get("kitCost") else ""
            buy = f"""<p class="bf-price"><b class="tnum">{money(o['price'])}</b> <span>+ HST</span></p>
        <p class="bf-was">Workshop price for this date &middot; regular {money(c['price'])}</p>
        <input type="hidden" data-studio value="{E(k['studio'])}">
        {kit}
        <button class="btn btn-p bf-go" type="button" data-go>Reserve My Spot</button>
        <a class="bf-more" href="/courses/{E(c['slug'])}/">About this course</a>
        <p class="bf-min">{E(MIN_SHORT)}</p>"""
        else:
            buy = f"""<p class="bf-price"><b class="tnum">{money(c['price'])}</b> <span>+ HST</span></p>
        <a class="btn btn-p" href="/courses/{E(c['slug'])}/">Enrol in this course</a>"""
        cards.append(f"""<article class="card bf-card" data-until="{E(k.get('endDate') or k['date'])}"{f' data-offer="{E(k["id"])}"' if o else ""}>
        <p class="bf-date">{E(day)}</p>
        <h2>{E(c['name'])}</h2>
        <p class="bf-time">{E(time)}{" each day" if k.get("endDate") else ""} &middot; {E(studio)}</p>
        {buy}
      </article>""")
    return (f'<div class="bf-grid">{"".join(cards)}</div>' if cards else
            f'<div class="card"><p>{E(empty)}</p></div>')

def page_classes():
    # data-live-classes: the Worker swaps this for the live list (staff edit
    # the workshops in the apps; worker/workshops.js). What is built here is
    # the fallback, served as it is if the database cannot be read.
    listing = f'<div data-live-classes>{class_cards(upcoming_classes())}</div>'
    return ("/classes/", f"Upcoming Classes | {SITE['short']}",
      "Prescheduled workshops at NAE's studios: dates, times, studios and workshop prices, with online booking.",
      f"""<div class="wrap pad" id="bf">
      <p class="eyebrow">Prescheduled workshops</p>
      <h1>Upcoming Classes</h1>
      <p class="lede">Hands-on prescheduled workshops in small groups. Pick your workshop, pay online, and your spot is booked.</p>
      <h2 class="h3" id="register" style="margin:1.6rem 0 0;scroll-margin-top:calc(var(--hdr-h,64px) + 16px)">How to register</h2>
      <ol class="steps" id="how" aria-label="How it works" style="margin:1rem 0 .4rem;padding:0">
        <li><h2 class="h4">Pick a date</h2><p>Choose a workshop and studio below.</p></li>
        <li><h2 class="h4">Pay securely online</h2><p>Your spot is booked and confirmed by email.</p></li>
        <li><h2 class="h4">Train hands-on</h2><p>In a small group, with your trainer beside you.</p></li>
        <li><h2 class="h4">Get your certificate</h2><p>A certificate of completion when you finish. Kits are optional.</p></li>
      </ol>
      <p class="fine">Questions first? <a href="{E(SITE['booking'])}" rel="noopener">Book a call</a> or call {TEL}.</p>
      <p class="co-msg" data-msg hidden></p>
      {holiday_block()}
      {listing}
      <p class="fine bf-min-full">{E(MIN_FULL)}</p>
      <div class="card bf-code">
        <h2>Don't see a date that works?</h2>
        <p>Every course can also be booked on a date that suits you. Enrol, then ask for the dates you'd like from My courses.</p>
        <a class="btn" href="/courses/">Browse Courses</a>
      </div>
      <p class="fine">Prices are per person, plus HST. Kits are optional and priced separately.
        Questions? Call {TEL} or email {E(SITE['email'])}.</p>
      </div>
      <script>(function(){{var t=new Date().toISOString().slice(0,10);
      document.querySelectorAll('[data-until]').forEach(function(c){{if(c.getAttribute('data-until')<t)c.remove();}});}})();</script>
      <script src="/blackfriday.js" defer></script>""")

def _ontario_utc(day, hm):
    """An Ontario wall-clock time as a UTC ISO string."""
    from zoneinfo import ZoneInfo
    t = datetime.datetime.fromisoformat(f"{day}T{hm}").replace(tzinfo=ZoneInfo("America/Toronto"))
    return t.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

def class_offers():
    """The ready classes with a promo price, as checkout offers: the price is
       decided here, never by the page. On sale until the class starts. The
       build refuses a promo that is not below the course's own price."""
    out = []
    for k in CLASSES["classes"]:
        if not (class_ready(k) and k.get("promo")):
            continue
        c = _BY_ID[k["courseId"]]
        if not k["promo"] < c["price"]:
            raise SystemExit(f"classes.json: {k['id']} promo {k['promo']} is not below the course price {c['price']}")
        out.append({"id": k["id"], "courseId": k["courseId"], "title": c["name"], "date": k["date"],
                    "endDate": k.get("endDate"), "start": k["start"], "end": k["end"], "price": k["promo"],
                    "locations": [k["studio"]], "kit": True, "ends": _ontario_utc(k["date"], k["start"])})
    return out

def write_classes():
    """The same list for the Worker: the first copy of the workshops in the
       website's database (worker/workshops.js seeds any id it has not seen,
       promo price included), and the fallback if that cannot be read. After
       that, staff edit them in the apps; a deploy never overwrites an edit."""
    out = [{x: k.get(x) for x in ("id", "courseId", "studio", "date", "endDate", "start", "end", "promo")}
           for k in CLASSES["classes"]]
    with open(os.path.join(ROOT, "worker", "classes.json"), "w", encoding="utf-8") as f:
        json.dump({"classes": out}, f, indent=1)
    return len(out)

# ---------------------------------------------------------------- booking (students)
# Booking the sessions of a course the student has paid for (worker/booking.js,
# worker/booking-engine.js). Reached from My courses; kept out of search.
def page_book():
    return ("/account/book/", f"Book your sessions | {SITE['short']}",
      "Choose the dates and times for your course sessions.",
      f"""<div class="wrap pad"><div class="sch"><div class="card" id="book">
      <p class="eyebrow">Your course</p><h1 style="margin-bottom:.4rem" data-title>Book your sessions</h1>
      <p class="lede" data-plan></p>
      <p class="co-msg" data-msg hidden></p>
      <div data-mine hidden><h2 class="sch-h">Your sessions</h2><ul class="dash-list" data-mine-list></ul>
        <p class="fine">Need to change a session? Call {TEL} or email {E(SITE['email'])}.</p></div>
      <div data-pick hidden>
        <div data-classes hidden><h2 class="sch-h">Upcoming classes</h2>
          <p class="fine" style="margin:0 0 .6rem">Join a dated class for this course. Your spot is confirmed by email once your instructor is set.</p>
          <ul class="dash-list" data-class-list></ul>
          <h2 class="sch-h">Or choose your own times</h2></div>
        <label class="fld"><span>Studio</span><select id="bk-studio"></select></label>
        <div class="bk-nav"><button class="btn" type="button" data-prev>&larr; Earlier</button>
          <strong data-range></strong><button class="btn" type="button" data-next>Later &rarr;</button></div>
        <p class="fine" data-count></p>
        <div class="bk-days" data-days></div>
        <p class="fine" data-none hidden>No open times in these two weeks. Try later dates, or ask for a time below.</p>
        <button class="btn btn-p sch-go" type="button" data-confirm disabled>Request these sessions</button>
        <p class="fine">Every booking is confirmed by email once your instructor is set.</p>
        <h2 class="sch-h">Can't find a time that works?</h2>
        <p class="fine" style="margin:0 0 .6rem">Tell us when you'd like to come. We will check with the instructors and get back to you by email.</p>
        <form data-form="request" novalidate>
          <div class="sch-2">
            <label class="fld"><span>Date</span><input type="date" data-wd></label><label class="fld"><span>Start time</span><input type="time" data-wt step="1800"></label>
            <label class="fld"><span>Another date (optional)</span><input type="date" data-wd></label><label class="fld"><span>Start time</span><input type="time" data-wt step="1800"></label>
          </div>
          <label class="fld"><span>Anything we should know? (optional)</span><textarea id="bk-note" maxlength="1000" rows="3"></textarea></label>
          <button class="btn" type="submit">Request these times</button>
        </form>
      </div>
      <p data-out hidden><a class="btn btn-p" href="/account/">Sign in</a></p>
      </div></div></div>
      <script src="/book.js" defer></script>""")

# ---------------------------------------------------------------- team
# No names and no photographs until each person signs off on their own name,
# portrait and biography (content/media.json "team"). Silhouettes below are
# original drawings for this site, used only beside a real name.
HAIR = [
 '<path d="M27,46 Q27,19 50,19 Q73,19 73,46 L73,78 L65,78 L65,45 Q65,31 50,31 Q35,31 35,45 L35,78 L27,78 Z"/>',
 '<path d="M29,46 Q29,24 50,24 Q71,24 71,46 L71,52 L64,52 L64,44 Q64,32 50,32 Q36,32 36,44 L36,52 L29,52 Z"/><circle cx="50" cy="14" r="8.5"/>',
 '<path d="M28,47 Q28,20 50,20 Q72,20 72,47 L72,60 Q72,64 68,64 L64,64 L64,45 Q64,31 50,31 Q36,31 36,45 L36,64 L32,64 Q28,64 28,60 Z"/>',
 '<g><circle cx="34" cy="32" r="9"/><circle cx="50" cy="24" r="10"/><circle cx="66" cy="32" r="9"/><circle cx="29" cy="45" r="7"/><circle cx="71" cy="45" r="7"/></g>',
 '<path d="M30,46 Q30,21 50,21 Q70,21 70,46 L70,50 L64,50 L64,44 Q64,31 50,31 Q36,31 36,44 L36,50 L30,50 Z"/><path d="M68,38 Q84,44 82,60 Q80,74 70,76 Q78,64 74,52 Q71,44 66,42 Z"/>',
 '<path d="M30,46 Q30,21 50,21 Q70,21 70,46 L70,50 L64,50 L64,44 Q64,31 50,31 Q36,31 36,44 L36,50 L30,50 Z"/><path d="M31,44 Q25,58 28,78 L35,78 Q31,58 36,46 Z"/><path d="M69,44 Q75,58 72,78 L65,78 Q69,58 64,46 Z"/>',
 '<path d="M31,45 Q31,23 50,23 Q69,23 69,45 L69,47 L63,47 Q63,33 50,33 Q37,33 37,47 L31,47 Z"/>',
 '<path d="M27,46 Q27,19 50,19 Q73,19 73,46 Q77,58 71,66 Q74,74 68,79 L64,79 Q68,70 65,62 Q68,52 65,45 Q65,31 50,31 Q35,31 35,45 Q32,52 35,62 Q32,70 36,79 L32,79 Q26,74 29,66 Q23,58 27,46 Z"/>',
 '<path d="M29,45 Q29,21 50,21 Q71,21 71,45 L71,49 L29,49 Z"/><path d="M27,40 Q38,33 50,33 Q62,33 73,40 L73,50 Q62,44 50,44 Q38,44 27,50 Z" opacity=".55"/>',
 '<path d="M31,46 Q29,22 50,22 Q70,22 70,42 Q64,34 52,36 Q42,38 38,47 Z"/>',
 '<path d="M27,46 Q27,19 50,19 Q73,19 73,46 L73,76 L65,76 L65,45 Q65,31 50,31 Q35,31 35,45 L35,76 L27,76 Z"/><path d="M28,36 Q50,28 72,36 L72,42 Q50,34 28,42 Z" opacity=".5"/>',
]
def avatar(i, size=74):
    warm = i % 2 == 0
    ink  = "var(--plum)" if warm else "var(--vir-ink)"
    x2,y2 = [(1,1),(0,1),(1,0),(1,0.35)][i % 4]
    s1,s2 = ("var(--plum-soft)","var(--vir-soft)") if warm else ("var(--vir-soft)","var(--plum-soft)")
    return (f'<svg class="avsvg" viewBox="0 0 100 100" width="{size}" height="{size}" role="img" '
      f'aria-label="Illustrated silhouette placeholder"><defs>'
      f'<linearGradient id="ag{i}" x1="0" y1="0" x2="{x2}" y2="{y2}">'
      f'<stop offset="0" stop-color="{s1}"/><stop offset="1" stop-color="{s2}"/></linearGradient>'
      f'<clipPath id="cag{i}"><circle cx="50" cy="50" r="50"/></clipPath></defs>'
      f'<g clip-path="url(#cag{i})"><rect width="100" height="100" fill="url(#ag{i})"/>'
      f'<g fill="{ink}"><path d="M14,100 Q14,71 50,71 Q86,71 86,100 Z"/>'
      f'<circle cx="50" cy="45" r="18"/>{HAIR[i % len(HAIR)]}</g></g></svg>')

def page_team():
    people = team_people()
    if people:
        def card(i, p):
            pic = (f'<img src="{p["photo"]}" alt="" loading="lazy" decoding="async">' if p["photo"]
                   else avatar(i))
            return (f'<div class="tcard"><div class="av">{pic}</div><h3>{E(p["name"])}</h3>'
                    f'<p>{E(p["role"])}</p></div>')
        lead = [p for p in people if p["group"] == "lead"]
        inst = [p for p in people if p["group"] == "inst"]
        sections = "".join(
            f'<h2 style="margin:1.8rem 0 1rem">{label}</h2><div class="tgrid">'
            + "".join(card(i, p) for i, p in enumerate(group)) + '</div>'
            for label, group in (("Leadership", lead), ("Instructors", inst)) if group)
        body = f"""<div class="wrap pad">
  <p class="eyebrow">Who you will be working with</p><h1 style="margin-bottom:.7rem">Our team</h1>
  <p class="lede" style="margin-bottom:1.6rem">The people who run our studios and teach our courses.
    Each course is taught by an instructor who works in that subject, so you learn from someone who
    does the work every day.</p>
  <div class="pfgrid">{"".join(profile_card(x) for x in PEOPLE)}</div>
  {sections}
</div>"""
        return ("/our-team/", f"Our Team | {SITE['short']}",
                "The people who teach at NAE, across our Ontario studios.", body)
    # No approved names or photos yet (content/media.json "team"): the page
    # shows the founder and what the team is, and no rows of placeholder
    # silhouettes, which read as unfinished (Vagisha, 3 Nov 2026: "This page is
    # also not ready"). The cards come back by themselves once "team" is filled.
    body = f"""<div class="wrap pad">
  <p class="eyebrow">Who you will be working with</p><h1 style="margin-bottom:.7rem">Our team</h1>
  <p class="lede" style="margin-bottom:1.6rem">The people behind NAE. Each course is taught by an
    instructor who works in that subject, so you learn from someone who does the work every day.</p>
  <div class="pfgrid">{"".join(profile_card(x) for x in PEOPLE)}</div>
  <div class="cta" style="margin-top:2rem"><div><strong>Ready to start?</strong>
    <span>Browse every course, or book a call and we will help you choose.</span></div>
    <div class="ctab"><a class="btn btn-p" href="/courses/">Explore courses</a></div></div>
</div>"""
    return ("/our-team/", f"Our Team | {SITE['short']}",
            "The people who teach at NAE, across our Ontario studios.", body)

# ---------------------------------------------------------------- profile pages
# One page per person who is the face of the school, from content/people/<slug>.json.
# Only "approved" sections with a body are published. A "draft" carries the
# questions to ask instead of words, so nothing goes up in someone's voice that
# they have not said; the build lists what is still waiting.
PEOPLE_DIR = os.path.join(ROOT, "content", "people")
PROFILE_NOTES = []

def _people():
    out = []
    if not os.path.isdir(PEOPLE_DIR):
        return out
    for fn in sorted(os.listdir(PEOPLE_DIR)):
        if not fn.endswith(".json"):
            continue
        try:
            with open(os.path.join(PEOPLE_DIR, fn), encoding="utf-8") as fh:
                d = json.load(fh)
        except (OSError, ValueError) as e:
            sys.exit(f"content/people/{fn} could not be read: {e}")
        if not isinstance(d, dict) or not str(d.get("name") or "").strip() or not d.get("slug"):
            sys.exit(f"content/people/{fn} needs at least a name and a slug")
        # The slug becomes a folder under public/our-team/ and part of a link,
        # so only a plain lower-case name is accepted.
        if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", str(d["slug"])):
            sys.exit(f"content/people/{fn}: slug must be lower-case letters, digits and hyphens")
        if str(d.get("status") or "").lower() == "draft":
            PROFILE_NOTES.append(f"/our-team/{d['slug']}/: whole profile is a draft - "
                                 + (d.get("status_note") or "not published"))
            continue
        out.append(d)
    return sorted(out, key=lambda d: (d.get("order", 99), d["name"]))
PEOPLE = _people()

def _person_media(slug):
    v = (MEDIA.get("people") or {}).get(slug) if isinstance(MEDIA.get("people"), dict) else None
    return v if isinstance(v, dict) else {}

def profile_card(p):
    """The feature card on Our team that leads to the person's own page."""
    m = _person_media(p["slug"])
    # "card_photo" lets a person's page use a wider shot (two people, a studio)
    # while the round card waits for a portrait; set to "" it shows initials.
    photo = media_url(m["card_photo"]) if "card_photo" in m else media_url(m.get("photo"))
    first = p["name"].split()[0]
    pic = (f'<img src="{photo}" alt="" loading="lazy" decoding="async">' if photo
           else f'<span class="initials" aria-hidden="true">{E(first[:1])}</span>')
    return (f'<a class="pfcard" href="/our-team/{p["slug"]}/"><div class="av">{pic}</div>'
            f'<div><p class="pfrole">{E(p.get("card_label") or p.get("title") or "")}</p>'
            f'<h2>{E(p["name"])}</h2><p>{E(p.get("intro") or "")}</p>'
            f'<span class="pflink">Meet {E(first)}</span></div></a>')

def page_profile(p):
    slug, name = p["slug"], p["name"]
    first = name.split()[0]
    m = _person_media(slug)
    photo = media_url(m.get("photo"))
    video = media_url(m.get("video"), "video")
    poster = media_url(m.get("poster"))
    portrait = (f'<img src="{photo}" alt="{E(m.get("alt") or name)}" decoding="async">' if photo
                else avatar(0, 260))
    secs, waiting = [], []
    for s in p.get("sections") or []:
        if not isinstance(s, dict):
            continue
        has_body = bool(s.get("body") or s.get("list"))
        if s.get("status") != "approved" or not has_body:
            waiting.append(s.get("heading") or s.get("id") or "?")
            continue
        paras = "".join(f"<p>{E(t)}</p>" for t in s.get("body") or [])
        items = "".join(f"<li>{E(t)}</li>" for t in s.get("list") or [])
        if items:
            paras += f'<ul class="pflist">{items}</ul>'
        secs.append(f'<section class="pfsec reveal" id="{E(s.get("id") or "")}">'
                    f'<h2>{E(s.get("heading") or "")}</h2>{paras}</section>')
    if waiting:
        PROFILE_NOTES.append(f"/our-team/{slug}/: waiting on {', '.join(waiting)}")

    # The page is about the person (Vagisha, 2 Nov 2026: "keep the page limited
    # to her", "just one button that takes people to the courses"). What NAE
    # offers lives on the course and studio pages, one button away.
    # Her YouTube video, if there is one (yt_section); otherwise a video file.
    message = yt_section("message", m.get("youtube"),
                         m.get("youtube_title") or f"A message from {first}",
                         media_url(m.get("youtube_still")))
    if not message and video:
        still = f' poster="{poster}"' if poster else ""
        message = (f'<section class="pfsec reveal" id="message"><h2>A message from {E(first)}</h2>'
                   f'<video class="pfvid" controls playsinline preload="metadata"{still} src="{video}"></video>'
                   f'</section>')
    # Each part sits where the brief puts it: about, journey, (vision), mission, ...
    order = [s.get("id") for s in p.get("sections") or [] if isinstance(s, dict)]
    def at(sid):
        return next((h for h in secs if f'id="{sid}"' in h), "")
    head = "".join(at(i) for i in ("about", "journey", "vision", "mission", "philosophy", "experience"))
    tail = "".join(at(i) for i in order if i not in
                   ("about", "journey", "vision", "mission", "philosophy", "experience"))
    body = f"""<div class="wrap pad">
  <nav class="crumb"><a href="/our-team/">Our team</a> / {E(name)}</nav>
  <div class="pfhero">
    <figure class="pfport reveal">{portrait}</figure>
    <div class="pfintro">
      <p class="eyebrow">{E(p.get("title") or "")}</p>
      <h1>{E(name)}</h1>
      <p class="lede">{E(p.get("intro") or "")}</p>
      <div class="ctab" style="margin-top:1.4rem">
        <a class="btn btn-p" href="{E(p.get("cta_href") or "/courses/")}">Explore courses</a></div>
    </div>
  </div>
  <div class="pfbody">{head}{message}{tail}</div>
  <div class="cta pfcta"><div><strong>Learn from {E(first)}</strong>
    <span>{E(p.get("cta_line") or "See the courses at NAE.")}</span></div>
    <div class="ctab"><a class="btn btn-p" href="{E(p.get("cta_href") or "/courses/")}">Explore courses</a></div></div>
</div>""" + ld({"@type": "ProfilePage", "url": f'{SITE["url"]}/our-team/{slug}/',
                "mainEntity": {"@type": "Person", "name": name, "jobTitle": p.get("title"),
                               "worksFor": {"@type": "Organization", "name": SITE["legal"],
                                            "url": SITE["url"] + "/"},
                               **({"alumniOf": {"@type": "CollegeOrUniversity", "name": p["alumniOf"]}}
                                  if p.get("alumniOf") else {})}})
    return (f"/our-team/{slug}/", f"{name}, {p.get('title') or ''} | {SITE['short']}",
            p.get("description") or p.get("intro") or name,
            body)

# ---------------------------------------------------------------- checkout data
# The Worker prices every order itself. If the amount came from the browser a
# buyer could edit it in devtools and pay $1 for a $1,895 course, so the only
# thing the page sends is a course id and whether the kit is wanted. This is
# that lookup, written at build time from the same catalogue the pages read -
# one source, so a price cannot drift between the page and the charge.
# ---------------------------------------------------------------- account
# One account for the website and the apps. The email and password somebody
# makes here are the same ones staff use for Hours & invoices, Inventory and
# Contacts; the role on the account decides what it opens, and an account made
# here opens only this page. The page is static. assets/account.js does the
# work against /api/auth/*, which the Worker passes to the accounts system
# (worker/index.js) - nothing about an account is stored by this site.
def _fld(label, id_, type_="text", ac="", extra=""):
    auto = f' autocomplete="{ac}"' if ac else ""
    return f'<label class="fld"><span>{label}</span><input id="{id_}" type="{type_}"{auto}{extra}></label>'

# The four-colour G, as Google supplies it for sign-in buttons. Never recoloured.
GOOGLE_G = ('<svg viewBox="0 0 48 48" aria-hidden="true">'
  '<path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>'
  '<path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>'
  '<path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>'
  '<path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>')

# Shown only once the accounts system says Google sign-in is set up
# (assets/account.js reads /api/auth/status), so a half-configured button
# never appears.
def _google(label):
    return (f'<div data-google hidden><a class="btn-google" href="#" data-google-go>{GOOGLE_G}'
            f'<span>{label}</span></a><p class="or">or with your email</p></div>')

def page_account():
    fld = _fld
    return ("/account/", f"Your account | {SITE['short']}",
      f"Sign in to your {SITE['short']} account, or make one.",
      f"""<div class="wrap pad"><div class="two"><div class="stack" id="acct">
      <div class="card" data-panel="loading"><p class="lede" style="margin:0">Checking whether you are signed in&hellip;</p></div>

      <div class="card" data-panel="signin" hidden>
        <p class="eyebrow">Your account</p><h1 style="margin-bottom:.8rem">Sign in</h1>
        <p class="co-msg" data-msg hidden></p>
        {_google("Continue with Google")}
        <form data-form="signin" novalidate>
          {fld("Email", "si-email", "email", "username", " required")}
          {fld("Password", "si-password", "password", "current-password", " required")}
          <button class="btn btn-p" type="submit">Sign in</button>
        </form>
        <p class="fine" data-forgot-link hidden><a href="#forgot" data-show="forgot">Forgotten your password?</a></p>
        <p class="fine" data-forgot-call>Forgotten your password? Call {TEL} or email {E(SITE['email'])}
          and we will set you a new one.</p>
        <hr class="r">
        <h2 style="margin-bottom:.4rem">New here?</h2>
        <p style="margin:0 0 .9rem">Make an account with Google, or with your email and a password.</p>
        <button class="btn" type="button" data-show="signup">Make an account</button>
      </div>

      <div class="card" data-panel="code" hidden>
        <p class="eyebrow">Your account</p><h1 style="margin-bottom:.8rem">Check your email</h1>
        <p class="co-msg" data-msg hidden></p>
        <p data-code-where>We sent a six-digit code to your email address.</p>
        <form data-form="code" novalidate>
          {fld("Code", "cd-code", "text", "one-time-code", ' required inputmode="numeric" maxlength="7"')}
          <button class="btn btn-p" type="submit">Sign in</button>
        </form>
        <p class="fine">Your account also opens the work tools, so a device it has not used before needs
          this code. Once you are in, this device is remembered for 90 days.</p>
        <p class="fine">No email? Look in spam, or <a href="#" data-code-again>send a new code</a>.
          <a href="#" data-show="signin">Back to sign in</a></p>
      </div>

      <div class="card" data-panel="signup" hidden>
        <p class="eyebrow">Your account</p><h1 style="margin-bottom:.8rem">Make an account</h1>
        <p class="co-msg" data-msg hidden></p>
        {_google("Sign up with Google")}
        <form data-form="signup" novalidate>
          {fld("Your name", "su-name", "text", "name", ' required maxlength="120"')}
          {fld("Email", "su-email", "email", "email", " required")}
          {fld("Phone (optional)", "su-phone", "tel", "tel", ' maxlength="40"')}
          {fld("Password &mdash; at least 12 characters", "su-password", "password", "new-password", ' required minlength="12"')}
          {fld("Type it once more", "su-again", "password", "new-password", ' required minlength="12"')}
          <label class="agree"><input type="checkbox" id="su-agree" required>
            <span>I agree to the <a href="/terms/" target="_blank" rel="noopener">Terms</a> and the
            <a href="/privacy/" target="_blank" rel="noopener">Privacy Policy</a>.</span></label>
          <button class="btn btn-p" type="submit">Make my account</button>
        </form>
        <p class="fine">Already have one? <a href="#" data-show="signin">Sign in instead</a>.</p>
      </div>

      <div class="card" data-panel="terms" hidden>
        <p class="eyebrow">Your account</p><h1 style="margin-bottom:.8rem">One quick thing</h1>
        <p class="co-msg" data-msg hidden></p>
        <p>We have updated our <a href="/privacy/" target="_blank" rel="noopener">Privacy Policy</a>
          and <a href="/terms/" target="_blank" rel="noopener">Terms</a>. Please read them and agree to
          carry on to your account.</p>
        <form data-form="terms" novalidate>
          <label class="agree"><input type="checkbox" id="te-agree" required>
            <span>I agree to the Terms and the Privacy Policy.</span></label>
          <button class="btn btn-p" type="submit">Agree and continue</button>
        </form>
        <p class="fine">Not now? <a href="#" data-signout>Sign out</a>.</p>
      </div>

      <div class="card" data-panel="forgot" hidden>
        <p class="eyebrow">Your account</p><h1 style="margin-bottom:.8rem">Forgotten your password?</h1>
        <p class="co-msg" data-msg hidden></p>
        <p>Enter the email address on your account. We will email you a link to choose a new
          password; it works once, for an hour.</p>
        <form data-form="forgot" novalidate>
          {fld("Email", "fo-email", "email", "username", " required")}
          <button class="btn btn-p" type="submit">Email me a link</button>
        </form>
        <p class="fine"><a href="#" data-show="signin">Back to sign in</a></p>
      </div>

      <div class="card" data-panel="reset" hidden>
        <p class="eyebrow">Your account</p><h1 style="margin-bottom:.8rem">Choose a new password</h1>
        <p class="co-msg" data-msg hidden></p>
        <form data-form="reset" novalidate>
          {fld("New password &mdash; at least 12 characters", "re-next", "password", "new-password", ' required minlength="12"')}
          {fld("Type it once more", "re-again", "password", "new-password", ' required minlength="12"')}
          <button class="btn btn-p" type="submit">Save and sign in</button>
        </form>
        <p class="fine">Saving it signs you out everywhere else. Link not working?
          <a href="#forgot" data-show="forgot">Ask for a new one</a>.</p>
      </div>

      <div class="card" data-panel="change" hidden>
        <p class="eyebrow">Your account</p><h1 style="margin-bottom:.8rem">Choose your own password</h1>
        <p class="co-msg" data-msg hidden></p>
        <p>The password you were given is temporary. Pick one only you know.</p>
        <form data-form="change" novalidate>
          {fld("The temporary password you were given", "ch-current", "password", "current-password")}
          {fld("New password &mdash; at least 12 characters", "ch-next", "password", "new-password", ' required minlength="12"')}
          {fld("Type it once more", "ch-again", "password", "new-password", ' required minlength="12"')}
          <button class="btn btn-p" type="submit">Save and continue</button>
        </form>
      </div>

      <div class="card" data-panel="me" hidden>
        <div class="dash-head">
          <div><p class="eyebrow">Your account</p><h1 data-hello>Hello</h1>
            <p class="lede" data-email></p><span class="role-chip" data-role></span></div>
          <button class="btn btn-g dash-out" type="button" data-signout>Sign out</button>
        </div>
        <p class="co-msg" data-msg="me" hidden></p>
        <nav class="dash-tabs" role="tablist" aria-label="Your account">
          <a href="#home" role="tab" data-tab="home">Home</a>
          <a href="#courses" role="tab" data-tab="courses" hidden>My Courses</a>
          <a href="#tools" role="tab" data-tab="tools" hidden>NAE App</a>
          <a href="#profile" role="tab" data-tab="profile" hidden>My Profile</a>
          <a href="#details" role="tab" data-tab="details">Details</a>
          <a href="#security" role="tab" data-tab="security">Security</a>
          <a href="#site-change" role="tab" data-tab="site-change" hidden>Site Changes</a>
        </nav>

        <section class="dash-panel" role="tabpanel" data-tabpanel="home">
          <div class="dash-alert" data-verify hidden>
            <p>Please confirm your email address: we sent you a link when you made your account.</p>
            <p class="co-msg" data-msg="verify" hidden></p>
            <button class="btn" type="button" data-resend>Send the link again</button>
          </div>
          <div class="dash-alert" data-applicant hidden>
            <p><strong>We have your application to teach</strong><span data-applicant-role></span>, sent
              <span data-applicant-at></span>. We will be in touch by email.</p>
            <p data-applicant-book hidden><a class="btn btn-p" href="#" target="_blank" rel="noopener">Book a call</a></p>
            <p class="fine" style="margin:.3rem 0 0">If we work together, we switch this account on for teaching.
              You will not need a new one.</p>
          </div>
          <div class="dash-gift" data-gift hidden>
            <p class="dash-gift-h">Your welcome gift</p>
            <p><strong data-gift-amount></strong> off your first course of <span data-gift-min></span> or more, until <span data-gift-until></span>.</p>
            <p class="dash-gift-code"><code data-gift-code></code> <button class="btn" type="button" data-gift-copy>Copy</button></p>
            <p class="fine" style="margin:.3rem 0 0">Enter it at checkout. One use; not valid on prescheduled workshops.</p>
          </div>
          <div class="dash-tiles" data-tiles></div>
        </section>

        <section class="dash-panel" role="tabpanel" data-tabpanel="courses" hidden>
          <h2>My courses</h2>
          <p class="co-msg" data-msg="courses" hidden></p>
          <ul class="dash-list" data-courses></ul>
          <div data-courses-empty hidden>
            <p>No courses on this account yet. Courses you pay for online, with this email address, show
              up here.</p>
            <p><a class="btn btn-p" href="/courses/">Browse courses</a>
              <a class="btn btn-g" href="{SITE["booking"]}" rel="noopener">Book a call</a></p>
          </div>
          <p class="fine">Questions about a course you have paid for? Call {TEL} or email
            {E(SITE['email'])}.</p>
        </section>

        <section class="dash-panel" role="tabpanel" data-tabpanel="tools" hidden>
          <h2>The NAE app</h2>
          <p>Students, Hours, Calendar and the rest are one app now, with one menu. Start at Home; it may ask you to sign in there too.</p>
          <div class="dash-tiles" data-tools></div>
          <p class="fine">Need something your role does not open? Ask an administrator.</p>
        </section>

        <section class="dash-panel" role="tabpanel" data-tabpanel="profile" hidden>
          <h2>My profile</h2>
          <p>A few lines about you, so Kalleigh and your instructors can help you get where you want to go.
            Only NAE's team sees this.</p>
          <p class="co-msg" data-msg="profile" hidden></p>
          <form data-form="profile" novalidate>
            <label class="fld"><span>Why do you want to become a beautician?</span><textarea id="pf-why" rows="3" maxlength="1500"></textarea></label>
            <label class="fld"><span>Your goals</span><textarea id="pf-goals" rows="3" maxlength="1500" placeholder="For example: open my own lash studio, work in a salon, add brows to my services"></textarea></label>
            <label class="fld"><span>Your plan to get there</span><textarea id="pf-plan" rows="3" maxlength="1500" placeholder="Which courses, by when, and anything you need help with"></textarea></label>
            <button class="btn btn-p" type="submit">Save</button>
          </form>
        </section>

        <section class="dash-panel" role="tabpanel" data-tabpanel="details" hidden>
          <h2>Your details</h2>
          <p class="co-msg" data-msg="details" hidden></p>
          <form data-form="details" novalidate>
            <label class="fld"><span>Email</span><input id="me-email" type="email" disabled></label>
            {fld("Name", "me-name", "text", "name", ' maxlength="120"')}
            {fld("Phone", "me-phone", "tel", "tel", ' maxlength="40"')}
            <button class="btn btn-p" type="submit">Save</button>
          </form>
          <p class="fine">To change your email address or close your account, call {TEL} or
            email {E(SITE['email'])}.</p>
        </section>

        <section class="dash-panel" role="tabpanel" data-tabpanel="site-change" hidden>
          <h2>Ask for a site change</h2>
          <p>Pick the page, say what to change, and add a photo if it helps. It goes to
            admin@beautycourse.ca, and you'll get the reply by email.</p>
          <p class="co-msg" data-msg="site-change" hidden></p>
          <form data-form="site-change" novalidate>
            <label class="fld"><span>Page</span><input id="sc-page" type="text" list="sc-pages" autocomplete="off"
              placeholder="Start typing a page name, or paste its link" maxlength="300" required></label>
            <datalist id="sc-pages"></datalist>
            <label class="fld"><span>What should change?</span><textarea id="sc-change" rows="5" maxlength="4000" required
              placeholder="For example: use the new photo, and change the second paragraph to say..."></textarea></label>
            <label class="fld"><span>Photo (optional)</span><input id="sc-photo" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif"></label>
            <button class="btn btn-p" type="submit">Send request</button>
          </form>
        </section>

        <section class="dash-panel" role="tabpanel" data-tabpanel="security" hidden>
          <h2>Sign in with Google</h2>
          <p class="co-msg" data-msg="google" hidden></p>
          <div class="dash-row" data-google-linked hidden>
            <p>Connected to <strong data-google-email></strong>.</p>
            <button class="btn btn-g" type="button" data-unlink>Disconnect</button>
          </div>
          <div class="dash-row" data-google-unlinked hidden>
            <p>Connect your Google account to sign in with one tap.</p>
            <a class="btn-google" style="width:auto" href="#" data-google-link>{GOOGLE_G}<span>Connect Google</span></a>
          </div>
          <p class="fine" data-google-off hidden>Signing in with Google is not available just now.</p>

          <h2>Password</h2>
          <p class="co-msg" data-msg="password" hidden></p>
          <div class="dash-row">
            <p data-pw-summary>You sign in with your email and password.</p>
            <button class="btn btn-g" type="button" data-pw-open>Change password</button>
          </div>
          <form class="dash-more" data-form="password" novalidate hidden>
            <span data-pw-current>{fld("Current password", "pw-current", "password", "current-password")}</span>
            {fld("New password &mdash; at least 12 characters", "pw-next", "password", "new-password", ' required minlength="12"')}
            {fld("Type it once more", "pw-again", "password", "new-password", ' required minlength="12"')}
            <button class="btn btn-p" type="submit" data-pw-save>Save password</button>
            <button class="btn btn-g" type="button" data-pw-cancel>Cancel</button>
            <p class="fine" data-pw-note>Saving it signs you out everywhere else.</p>
          </form>

          <h2>About your account</h2>
          <ul class="bul">
            <li>One account for everything with {E(SITE['short'])}. If you work with us, the same sign-in
              opens the work tools.</li>
            <li>We keep your name, your email, your phone number if you give it, and your password in a
              form that cannot be read back by anyone, including us. With Google, we keep only your
              name, your email and Google's id for your account &mdash; never your Google password.</li>
            <li>Making an account does not sign you up for marketing email.</li>
          </ul>
          <p class="fine">More in our <a href="/privacy/">privacy policy</a>.</p>
        </section>
      </div>
      </div>

      <aside class="stack"><div class="card">
        <p class="eyebrow">About accounts</p>
        <ul class="bul" style="margin-top:.4rem">
          <li>One account for everything with {E(SITE['short'])}. If you work with us, the same email and
            password sign you in to the work tools.</li>
          <li>We keep your name, your email, your phone number if you give it, and your password in a
            form that cannot be read back by anyone, including us.</li>
          <li>Making an account does not sign you up for marketing email.</li>
          <li>To change your email address or close your account, call {TEL} or
            email {E(SITE['email'])}.</li>
        </ul>
        <p class="fine">More in our <a href="/privacy/">privacy policy</a>.</p>
      </div></aside>
      </div></div>
      <script src="/account.js" defer></script>""")

def mailing_address():
    """The mailing address for student emails: the studio SITE["mailingStudio"]
       names, written out in full whatever the site shows of it. Empty if that
       studio has no complete address - the Worker then sends no confirmation
       and tells the administrators why, rather than the whole site failing to
       build over one email."""
    loc = next((l for l in LOCS if l["id"] == SITE.get("mailingStudio")), None)
    a = (loc or {}).get("address") or {}
    if not all(a.get(k) for k in ("line1", "city", "province", "postal")):
        print(f"WARNING: no complete mailing address (studio {SITE.get('mailingStudio')!r}); "
              f"enrolment confirmations will not be emailed")
        return ""
    return f'{a["line1"]}, {a["city"]}, {a["province"]} {a["postal"]}'

def refund_policy():
    """The refund and cancellation policy, as the checkout links to it: the
       paragraphs under its heading on the About page, up to the sign-off. The
       Worker puts it in each buyer's enrolment email, so the email carries the
       policy they accepted and not a copy of it that can drift. If it cannot
       be found the build stops, because the checkout's own link to it would
       be broken too."""
    page = os.path.join(CLEAN, "page--about-national-association-of-estheticians-beauty-school.html")
    src = open(page, encoding="utf-8").read() if os.path.exists(page) else ""
    m = re.search(r'<h[1-6]\b[^>]*>\s*Withdraw and Refund Policy\s*</h[1-6]>', src, flags=re.I)
    paras = []
    if m:
        rest = src[m.end():]
        nxt = re.search(r'<h[1-6]\b', rest)
        for p in re.findall(r'<p\b[^>]*>(.*?)</p>', rest[:nxt.start()] if nxt else rest, flags=re.S):
            t = re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', '', p))).strip()
            if not t: continue
            if re.match(r'sincerely', t, flags=re.I): break
            paras.append(t)
    if len(paras) < 2:
        raise SystemExit("refund policy not found under 'Withdraw and Refund Policy' on the About page.\n"
                         "The checkout links to it and every enrolment email carries it; fix the page and re-run.")
    intro = paras[0] if paras[0].endswith(":") else ""
    return {"intro": intro, "items": paras[1:] if intro else paras}

def write_checkout_prices():
    """Everything the Worker needs from the catalogue, decided at build time
       where a buyer cannot reach it: the prices, and for the enrolment email
       the studios, who the seller is, and the refund policy; for the reply
       to a question, where to book a call and the site's own address."""
    out = {c["id"]: {"slug": c["slug"], "name": c["name"], "price": c["price"],
                     "kitCost": c.get("kitCost") or 0, "hasKit": bool(c.get("hasKit")),
                     "capAck": bool(c.get("capAck"))}
           for c in COURSES}
    # Only as much of a studio's address as the site shows (loc_addr).
    studios = {l["id"]: {"name": l["name"], "address": loc_addr(l)} for l in LOCS}
    seller = {"name": SITE["legal"], "address": mailing_address(),
              "phone": SITE["phone"], "email": SITE["email"]}
    path = os.path.join(ROOT, "worker", "prices.json")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"currency": "CAD", "cap": CAP_PRICE, "courses": out, "studios": studios,
                   "seller": seller, "refundPolicy": refund_policy(),
                   "booking": SITE["booking"], "site": SITE["domain"],
                   # Prescheduled workshops: the dated classes on /classes/ at Kalleigh's
                   # promo price, each on sale until it starts (worker/blackfriday.js).
                   "workshops": class_offers(),
                   # 12 days of Christmas, Days 1 and 12 (worker/holiday.js).
                   "holiday": {"deals": [{k: d[k] for k in ("id", "day", "label", "title", "starts", "ends", "endsText", "off", "courseId", "price") if k in d}
                                         for d in HOLIDAY["deals"]]}}, f, indent=2)
    return len(out)

def write_booking_config():
    """The booking rules for the Worker (worker/booking.js): studios, rooms,
       each course's session plan and who teaches what, from nae-data
       (data/booking-config.json, made by tools/booking/make_config.py)."""
    src = os.path.join(DATA, "booking-config.json")
    dst = os.path.join(ROOT, "worker", "booking-config.json")
    if not os.path.exists(src):
        if not os.path.exists(dst):
            with open(dst, "w", encoding="utf-8") as f: json.dump({}, f)
        return 0
    cfg = json.load(open(src, encoding="utf-8"))
    with open(dst, "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=1, ensure_ascii=False)
    return len(cfg.get("courses", {}))

# ---------------------------------------------------------------- build
PAGES = [page_home(), page_courses(), page_locations(), page_areas(), page_contact(), page_team(),
         page_account(), page_test_purchase(), page_book(), page_classes(), page_careers(), page_apply(), page_apply(indeed=True)]
PAGES += [page_posting(p) for p in OPEN_POSTINGS]
PAGES += [page_profile(x) for x in PEOPLE]
PAGES += [page_location(l) for l in LOCS]
PAGES += [page_course(c) for c in COURSES]
PAGES += [page_subject(k) for k, _ in SUBJECTS if any(c["subject"] == k for c in COURSES)]
PAGES += [page_area(*a) for a in AREAS]
PAGES += [page_region(r) for r in REGIONS]


# ---------------------------------------------------------------- migrated editorial
# Posts and pages carried over from WordPress, at the paths they already hold.
# Content has been through the compliance pass; the gate still runs on each one,
# so anything that slipped through is refused rather than published.
from urllib.parse import urlparse, unquote
# The corpus is committed here, in content/editorial. The build used to look
# for it beside the repo instead (../clean), and finding nothing there it built
# a site with no journal and emptied public/ to write it - 357 of the 430
# published pages gone in one run. NAE_CLEAN still points it elsewhere; a corpus that cannot be
# found now stops the build rather than costing the journal.
CLEAN = os.environ.get("NAE_CLEAN") or os.path.join(ROOT, "content", "editorial")
if not os.path.isdir(CLEAN):
    raise SystemExit(f"editorial corpus not found at {CLEAN}\n"
                     f"Building without it would delete every journal page. "
                     f"Set NAE_CLEAN to the content/editorial directory and re-run.")
GENERATED = {p for p,_,_,_ in PAGES}

refused = []
def stable_anchors(h):
    """The refund policy is linked from the checkout, and checkout needs a link
       that will not rot. The migrated heading carries a WordPress-generated id
       (E285) which means nothing and can change on any re-export, so give the
       heading a name the rest of the site can rely on. Added alongside the
       existing id rather than replacing it, so any old link still lands."""
    return re.sub(
        r'(<h[1-6]\b[^>]*>)(\s*Withdraw and Refund Policy\s*)(</h[1-6]>)',
        lambda m: (m.group(1)[:-1] + ' id="refunds">' if 'id="refunds"' not in m.group(1)
                   else m.group(1)) + m.group(2) + m.group(3),
        h, count=1, flags=re.I)


_NAE_TEL = re.compile(r"\(?\b289\)?[-. \u00a0]?968[-. \u00a0]?2028\b")
def link_phone(h):
    """NAE's number in the WordPress posts is plain text ("naeinc.ca | ... |
       289-968-2028", "Call now at 2899682028!"), so on a phone it can be
       neither tapped nor counted as a phone_click (see TEL). Only text between
       tags is touched, never inside a tag, an existing link, a script or a style,
       and only NAE's own number: other numbers in old posts belong to other people."""
    out, skip = [], 0
    for part in re.split(r"(<[^>]*>)", h):
        if part.startswith("<"):
            m = re.match(r"<(/?)(a|script|style|textarea|title)\b", part, re.I)
            if m: skip = max(0, skip + (-1 if m.group(1) else 1))
            out.append(part)
        elif skip:
            out.append(part)
        else:
            out.append(_NAE_TEL.sub(lambda m: f'<a href="tel:+1{_TEL_DIGITS}">{m.group(0)}</a>', part))
    return "".join(out)

def tidy_body(h):
    """Three defects that came across with the WordPress content.

       http:// assets. The site is served over https, so a browser blocks an
       http image outright - 71 of them, silently missing. They are already
       broken, so rewriting the scheme can only improve matters. Only src is
       touched: an http href still works, and some of these hosts cannot be
       reached from the build to confirm they answer on https.

       Heading levels. The template sets the page h1 from the title, and the
       article sits under it - but WordPress content picked levels by how the
       heading looked, so posts arrived with their own h1 (six, on /media/) or
       jumped straight from the title to an h3. The distinct levels a post
       actually uses are remapped onto consecutive ones starting at h2, which
       keeps whatever nesting the author intended and removes the skips.

       img with no alt attribute at all, which is different from alt="": a
       screen reader falls back to reading out the file name."""
    h = re.sub(r'src="http://', 'src="https://', h)

    """PayPal buttons from the WordPress days. Payment moved to Stripe Checkout
       on 29 Oct 2026, and a PayPal "Add to cart" button left in a journal post
       still takes money: the sale skips the enrolment record, the confirmation
       email, the lead and HST. Most of these forms came across empty; a few still
       held a live hosted button. Every one goes, along with PayPal's tracking
       pixel, so a re-export of the corpus cannot bring one back."""
    h = re.sub(r'<form\b[^>]*paypal\.com[^>]*>.*?</form>', '', h, flags=re.S | re.I)
    h = re.sub(r'<img\b[^>]*paypalobjects\.com[^>]*>', '', h, flags=re.I)
    h = link_phone(h)

    """Remap in document order, not by sorted level.

       Mapping the distinct levels a post uses onto h2, h3, h4 fixes the set but
       not the sequence. A body whose first heading was an h4 and whose second
       was an h2 came out h3 then h2, so the page read h1 -> h3 -> h2: still a
       skip, and one the old rule could not see because both levels were in
       range. Twenty-three pages were like that.

       Walking the headings in the order a reader meets them and keeping a stack
       of open sections preserves whatever nesting the author meant while making
       each heading at most one level deeper than the section containing it."""
    stack = []          # (original level, level we assigned it)
    pending = []        # assigned level, waiting for the matching close tag

    def relevel(m):
        closing, lv = m.group(1), int(m.group(2))
        if closing:
            return f"</h{pending.pop() if pending else 2}"
        while stack and stack[-1][0] >= lv:
            stack.pop()
        assigned = min(6, stack[-1][1] + 1) if stack else 2
        stack.append((lv, assigned))
        pending.append(assigned)
        return f"<h{assigned}"

    h = re.sub(r"<(/?)h([1-6])\b", relevel, h)
    """Alt text inherited from WordPress is mostly machine-generated - camera
       file names and social-media ids like "239607550_584230042749529_...".
       A screen reader reads those out digit by digit, which is worse than
       silence, and a search engine learns nothing from them. Clear the ones
       that are plainly not descriptions; leave anything that reads like words,
       including short ones like a logo's "NAE"."""
    def is_junk(a):
        a = a.strip()
        if not a: return False
        if re.fullmatch(r"(?i)(img|dsc|pxl|image|photo|screenshot)[\s_-]*\d+.*", a): return True
        if re.fullmatch(r"[\d\s_\-.()]+", a): return True
        if re.search(r"\.(jpe?g|png|gif|webp)$", a, re.I): return True
        if re.search(r"\d{8,}", a): return True
        letters = len(re.findall(r"[A-Za-z]", a)); digits = len(re.findall(r"\d", a))
        return bool(digits) and digits >= letters
    h = re.sub(r'\balt="([^"]*)"',
               lambda m: 'alt=""' if is_junk(html.unescape(m.group(1))) else m.group(0), h)

    h = re.sub(r'<img(?![^>]*\balt=)', '<img alt=""', h)

    """Alt text, where the file name actually says something.

       450 migrated images carried alt="", which is correct for decoration and
       wrong for a photograph of the thing the page is about - a screen reader
       skips it and a search engine learns nothing. WordPress names often carry
       a real description ("Canva-Woman-Curling-Her-Hair-741x1024.jpg"), so that
       becomes the alt text. Names that are just noise ("y6.png", "12k.png") are
       left empty rather than guessed at, because a wrong description is worse
       than none."""
    def from_name(m):
        whole, src = m.group(0), m.group(1)
        stem = re.sub(r"\.[a-z0-9]+$", "", src.rsplit("/", 1)[-1])
        stem = re.sub(r"[-_]?\d+x\d+$", "", stem)            # WordPress size suffix
        stem = unquote(stem).replace("%20", " ")
        words = [w for w in re.split(r"[-_+.\s]+", stem) if re.fullmatch(r"[A-Za-z]{3,}", w)]
        drop = {"canva", "img", "image", "photo", "copy", "final", "scaled", "edited", "png", "jpg", "jpeg"}
        words = [w for w in words if w.lower() not in drop]
        if len(words) < 2:
            return whole
        alt = " ".join(words)
        alt = alt[0].upper() + alt[1:]
        return whole.replace('alt=""', 'alt="%s"' % html.escape(alt[:120], quote=True))
    h = re.sub(r'<img [^>]*\bsrc="([^"]+)"[^>]*\balt=""[^>]*>', from_name, h)
    h = re.sub(r'<img [^>]*\balt=""[^>]*\bsrc="([^"]+)"[^>]*>', from_name, h)

    """The checker's one "very important" item on the live site: empty bold and
       strong tags, which came across from the WordPress editor and say nothing
       to anybody."""
    for tag in ("b", "strong", "em", "i"):
        h = re.sub(rf"<{tag}[^>]*>\s*</{tag}>", "", h)
    return h

# WooCommerce plumbing that came across with no content of its own: /shop/
# holds the single word "Shop" and /cart/ renders the literal shortcode
# [woocommerce_cart] as text. Both are dead ends, and the 404 page - which
# offers courses, studios and the journal - is a better place to land.
EMPTY_WOO = {"/shop/", "/cart/"}

# Journal pages kept in content/editorial but not published, each with the
# reason. Taking a page out here is reversible; deleting its source is not.
WITHHELD = {
    "/own-the-ultimate-beauty-business-in-canada/":
        "business-opportunity offer with an income figure and \"licensing included\"; "
        "out until Kalleigh decides with a lawyer whether it returns (second review C1, 1 Oct 2026)",
}
withheld = []

# Addresses the WordPress site served that now live somewhere else. One list,
# content/redirects.csv: each row is the old address, where it goes now, and why.
# Nothing is published at an old address on the list, links in the journal that
# point at one go straight to its new page, and public/_redirects answers the
# address itself with a permanent (301) redirect, so its search standing and
# inbound links move with it. _redirects is written only for a site at the root:
# in a subfolder the old site still answers its own addresses.
REDIRECTS = {}
_RFILE = os.path.join(ROOT, "content", "redirects.csv")
if os.path.exists(_RFILE):
    with open(_RFILE, newline="", encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            if (r.get("from") or "").strip():
                REDIRECTS[r["from"].strip()] = r["to"].strip()
_clash = sorted(set(REDIRECTS) & GENERATED)
if _clash:
    raise SystemExit(f"content/redirects.csv redirects pages the build generates: {_clash}")

# A course's address comes from its name, so renaming a course in Inventory moves
# its page - and the old address, which ads, bookmarks and other sites still point
# at, would otherwise answer with the 404 page from that moment on. The build keeps
# a record of every address each course id has been published at
# (public/_course-addresses.json, committed with the rest of public/ by whoever
# publishes) and answers each old one with a 301 to wherever the course lives now.
# A course that is archived or deleted sends its old addresses to the course list.
# Read here, before public/ is emptied. Nothing in this can stop a build: a record
# that is missing or unreadable just starts a new one from today's addresses.
_ADDR_FILE = "_course-addresses.json"
def _read_addresses():
    for d in (OUT, os.path.join(ROOT, "public")):
        try:
            with open(os.path.join(d, _ADDR_FILE), encoding="utf-8") as fh:
                data = json.load(fh).get("courses", {})
            return {k: [s for s in v if isinstance(s, str) and re.fullmatch(r"[a-z0-9-]+", s)]
                    for k, v in data.items() if isinstance(v, list)}
        except (OSError, ValueError, AttributeError):
            continue
    return {}
COURSE_ADDRESSES = _read_addresses()
_live_slug = {c["id"]: c["slug"] for c in COURSES}
for _cid, _slug in _live_slug.items():
    _seen = COURSE_ADDRESSES.setdefault(_cid, [])
    if _slug not in _seen: _seen.append(_slug)
MOVED = {}
for _cid, _slugs in COURSE_ADDRESSES.items():
    _to = f"/courses/{_live_slug[_cid]}/" if _cid in _live_slug else "/courses/"
    for _s in _slugs:
        _from = f"/courses/{_s}/"
        # Never redirect a page that is being built (a new course may take an old
        # name), and never second-guess a line someone wrote in redirects.csv.
        if _from == _to or _from in GENERATED or _from in REDIRECTS: continue
        MOVED[_from] = _to
REDIRECTS.update(MOVED)

def migrated_pages():
    out = []
    if not os.path.isdir(CLEAN): return out
    for f in sorted(glob.glob(os.path.join(CLEAN, "*.html"))):
        raw = open(f, encoding="utf-8").read()
        m = re.match(r"<!--\s*title:\s*(.*?)\n\s*url:\s*(.*?)\n\s*type:\s*(.*?)\s*-->\s*", raw, re.S)
        if not m: continue
        title, url, ptype = (x.strip() for x in m.groups())
        # WordPress stored entity-encoded titles. shell() escapes what it is
        # handed, so an encoded one came out double-escaped and the browser tab
        # read "&amp;" where the ampersand should be.
        title = trim_title(html.unescape(title))
        body_html = stable_anchors(tidy_body(raw[m.end():]))
        # WordPress emoji slugs arrive percent-encoded. Kept that way, the
        # directory on disk is literally named "%f0%9f%98%81…" while a browser
        # asking for that URL sends the encoded emoji, which the host decodes
        # back to the character - and finds nothing. Decode once, here, so the
        # directory and the link both carry the character itself.
        path = unquote(urlparse(url).path) or "/"
        if not path.endswith("/"): path += "/"
        if path in GENERATED: continue          # a generated page always wins
        if path in EMPTY_WOO: continue          # see EMPTY_WOO
        if path in WITHHELD: withheld.append(path); continue
        if path in REDIRECTS: continue            # see REDIRECTS
        plain = re.sub(r"<[^>]+>", " ", body_html)
        desc = re.sub(r"\s+", " ", html.unescape(plain)).strip()[:155]
        body = (f'<div class="wrap pad"><article class="prose">'
                f'<p class="bcrumb"><a href="/blog/">Journal</a><span>/</span>'
                f'<span>{E(title[:60])}</span></p>'
                f'<h1 style="margin-bottom:1rem">{E(title)}</h1>{body_html}</article></div>')
        # Check here, not only at write time: a page the gate will refuse must
        # not appear in the index either, or the index links into a 404.
        if check(shell(title, desc, path, body))[0]:
            refused.append(path); continue
        out.append((path, f"{title} | {SITE['short']}", desc, body, ptype))
    return out

MIG = migrated_pages()

def page_blog_index(entries):
    rows = "".join(
        f'<a class="crow" href="{p}"><div><h2>{E(t.rsplit(" | ",1)[0])}</h2>'
        f'<p>{E(d[:96])}&hellip;</p></div></a>' for p,t,d,_,ty in entries if ty == "post")
    n = sum(1 for e in entries if e[4] == "post")
    return ("/blog/", f"Journal | {SITE['short']}",
            "News, course announcements and notes from our studios.",
            f'<div class="wrap pad"><p class="eyebrow">Journal</p>'
            f'<h1 style="margin-bottom:.7rem">News &amp; notes</h1>'
            f'<p class="lede" style="margin-bottom:1.6rem">{n} posts from our studios.</p>{rows}</div>')

def taxonomy_pages(entries):
    """WordPress served a /category/<slug>/ and /tag/<slug>/ archive for every
       term, and a large share of the site's search traffic lands on them. They
       are rebuilt from the taxonomy captured alongside the corpus rather than
       from the 17MB export, so the build needs nothing but this repo.

       An archive only lists posts that actually got built: a term whose posts
       were all retired produces no page at all, rather than an empty one."""
    tax_file = os.path.join(CLEAN, "taxonomy.json")
    if not os.path.isfile(tax_file): return []
    tax = json.load(open(tax_file, encoding="utf-8"))
    # The area pages are posts in WordPress but are generated here, so an
    # archive has to be able to list them too - they are the pages the
    # area-name categories exist for. Anything already built is eligible.
    live = {p: (p, t, d) for p, t, d, _, ty in entries if ty == "post"}
    for p_, t_, d_, _b in PAGES:
        live.setdefault(p_, (p_, t_, d_))
    terms = {}   # (kind, slug) -> [name, [(path,title,desc), ...]]
    for path, rec in tax.items():
        if path not in live: continue
        for kind, key in (("category", "categories"), ("tag", "tags")):
            for slug, name in rec.get(key, []):
                terms.setdefault((kind, slug), [name, []])[1].append(live[path])
    def display(n):
        # WordPress stored some term names all-lowercase ("richmond hill"),
        # which reads as a typo in a page heading. Only touch those: a name
        # with any capital already is how someone chose to write it.
        return n.title() if n == n.lower() else n

    out = []
    for (kind, slug), (name, posts) in sorted(terms.items()):
        name = display(name)
        posts.sort(key=lambda x: x[1])
        rows = "".join(
            f'<a class="crow" href="{p}"><div><h2>{E(t.rsplit(" | ",1)[0])}</h2>'
            f'<p>{E(d[:96])}&hellip;</p></div></a>' for p, t, d in posts)
        label = "Category" if kind == "category" else "Tag"
        # WordPress kept both a category and a tag for most terms, and in a few
        # cases two categories reading the same. Rebuilt verbatim that gave 53
        # groups of pages sharing a <title> and a description with each other,
        # which is the one thing an archive page cannot afford. The kind goes in
        # the title, and the slug disambiguates the same-kind collisions.
        stem = slug.replace("-", " ")
        extra = f" ({stem})" if stem != name.lower() and kind == "category" else ""
        head = (f"{name}{extra}" if kind == "category"
                else f"Posts tagged {name}")
        out.append((f"/{kind}/{slug}/", f"{head} | {SITE['short']}",
                    f"{len(posts)} post{'s' if len(posts) != 1 else ''} "
                    f"{'filed under' if kind == 'category' else 'tagged'} {name} "
                    f"from {SITE['legal']}",
                    f'<div class="wrap pad"><p class="eyebrow">{label}</p>'
                    f'<h1 style="margin-bottom:.7rem">{E(name)}</h1>'
                    f'<p class="lede" style="margin-bottom:1.6rem">'
                    f'{len(posts)} post{"s" if len(posts) != 1 else ""}. '
                    f'<a href="/blog/">All posts</a></p>{rows}</div>'))
    return out

_listings = [page_blog_index(MIG)] + taxonomy_pages(MIG)
PAGES.extend(_listings)

# While the old site is up (LEGACY), the copied journal points at its originals and
# the pages that list it - the journal index, categories and tags - stay out of
# search: they would be the only copies left competing.
COPIED = {p for p, *_ in MIG} if LEGACY else set()
if LEGACY:
    NOINDEX |= {p for p, *_ in _listings}
    # The area pages are built at the same addresses as naeinc.ca's own
    # "beauty school near" posts, which carry about a fifth of its search clicks.
    # Indexed here as well, the two sites would compete for every town, and Google's
    # spam policy lists domains or pages aimed at specific cities that send people on
    # to one place as doorway abuse. So while naeinc.ca is up they serve visitors but stay out of
    # search and out of the sitemap. They come back the day naeinc.ca is redirected
    # here and LEGACY is set to None.
    NOINDEX |= {path for _, _, path in AREAS}
ALL = [(p,t,d,b) for p,t,d,b in PAGES] + [(p,t,d,b) for p,t,d,b,_ in MIG]

# WordPress served the same front page at / and at /home/. Both URLs are worth
# keeping, but only one may claim to be the home page, so /home/ points its
# canonical at / rather than competing with it for the same searches.
CANONICAL = {"/home/": "/"}

# Every page is put together and checked before anything is written. With
# NAE_STRICT=1 - set when the site republishes itself with nobody watching - a
# page the gate refuses stops the build before public/ is touched, instead of
# the site going out without it.
# Title Case for the site's own headings and buttons (Kalleigh, 14 Nov:
# "review site and capitalize where appropriate"), the way naeinc.ca writes
# them: "Book a Call", "Our Team". Running text stays in sentence case, and the
# journal posts carried over from WordPress keep their own headings.
_SMALL = {"a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "into", "nor", "of", "on", "or",
          "per", "the", "to", "via", "vs", "with"}
def _tc_word(w, first, last):
    def part(x, edge):
        if not x or not x[0].isalpha() or any(ch.isupper() for ch in x[1:]):
            return x                      # numbers, entities, NAE, eGift: as written
        if x.lower() in _SMALL and not edge:
            return x.lower()
        return x[0].upper() + x[1:]
    if any(ch.isupper() for ch in w[1:]):
        return w                          # e-Transfer, McKenzie: as written
    bits = w.split("-")
    return "-".join(part(b, (first and i == 0) or (last and i == len(bits) - 1) or i > 0) for i, b in enumerate(bits))
def title_case(text):
    words = text.split(" ")
    idx = [i for i, w in enumerate(words) if re.search(r"[A-Za-z]", w)]
    out = []
    for i, w in enumerate(words):
        # A word after a colon or dash starts a new phrase.
        after = i > 0 and re.search(r"[:\u2014]$|&mdash;$|^-$", words[i - 1] or "")
        out.append(_tc_word(w, bool(idx) and (i == idx[0] or after), bool(idx) and i == idx[-1]) if i in idx else w)
    return " ".join(out)
def _tc_text(inner):
    # Only the text between tags; never attributes or markup.
    return re.sub(r">([^<]+)<", lambda m: ">" + title_case(m.group(1)) + "<", ">" + inner + "<")[1:-1]
def title_headings(body):
    # data-asis: text copied word for word from elsewhere (the Indeed posting) keeps its own case.
    body = re.sub(r"(<(h[1-3])\b[^>]*>)(.*?)(</\2>)", lambda m: m.group(0) if "data-asis" in m.group(1)
                  else m.group(1) + _tc_text(m.group(3)) + m.group(4), body, flags=re.S)
    return re.sub(r'(<(a|button)\b[^>]*class="btn[^"]*"[^>]*>)([^<]+)(</\2>)',
                  lambda m: m.group(1) + title_case(m.group(3)) + m.group(4), body)

STRICT = os.environ.get("NAE_STRICT") == "1"
docs, quarantined, warned = [], [], []
seen = set()
for path, title, desc, body in ALL:
    if path in seen: continue
    seen.add(path)
    if path in GENERATED: body = title_headings(body)
    doc = shell(title, desc, path, body,
                canonical=(LEGACY + CANONICAL.get(path, path)) if path in COPIED else CANONICAL.get(path))
    blocks, warns = check(doc, strict=path in GENERATED, path=path)
    if blocks:
        quarantined.append((path, blocks)); continue
    if warns: warned.append((path, warns))
    docs.append((path, doc))
if STRICT and (quarantined or refused):
    for p, b in quarantined: print(f"refused by the gate: {p}  ->  {b}")
    for p in refused: print(f"refused by the gate: {p}")
    raise SystemExit("NAE_STRICT: the compliance gate refused a page, so nothing was written")

# Every redirect has to land on a page this build is about to write, or it is a
# 301 to a 404. Checked here, before public/ is touched, like the gate above. A
# course archived in Inventory takes its page with it, so a redirect to it falls
# back to the course list instead of stopping the site from updating.
_built = {p for p, _ in docs} | {"/sitemap.xml"}
retargeted = []
for _a, _b in list(REDIRECTS.items()):
    if _b not in _built and _b.startswith("/courses/") and "/courses/" in _built:
        REDIRECTS[_a] = "/courses/"; retargeted.append(f"{_a} -> {_b}")
_dead = [f"{a} -> {b}" for a, b in REDIRECTS.items() if b not in _built]
if _dead:
    raise SystemExit("content/redirects.csv points at pages this build does not write: " + "; ".join(_dead))

if os.path.isdir(OUT): shutil.rmtree(OUT)
os.makedirs(OUT, exist_ok=True)
# The palette lives in tokens.css and nowhere else. site.css is that plus the
# component rules; /brand/tokens.css is that on its own, so the coordinator,
# inventory and contacts apps can use the same values rather than keeping
# their own copies. Three copies of a palette is three palettes.
_tokens = open(os.path.join(HERE, "tokens.css"), encoding="utf-8").read()
_components = open(os.path.join(HERE, "components.css"), encoding="utf-8").read()
with open(os.path.join(OUT, "site.css"), "w", encoding="utf-8") as f:
    f.write(_tokens + _components)
# Static files that are served but not generated - the image library carried
# over from WordPress. They live in assets/ rather than in public/, because the
# build empties public/ on every run and would delete anything left there.
ASSETS = os.path.join(ROOT, "assets")
if os.path.isdir(ASSETS):
    def _skip(_d, names):
        # originals/ holds the artwork as supplied - the served sizes are
        # generated from it, so shipping it too would double the payload.
        return {"originals"} & set(names)
    for name in sorted(os.listdir(ASSETS)):
        src = os.path.join(ASSETS, name)
        dst = os.path.join(OUT, name)
        if os.path.isdir(src): shutil.copytree(src, dst, ignore=_skip)
        else: shutil.copy(src, dst)

# Published after the assets copy: that step creates public/brand itself and
# shutil.copytree refuses a directory that already exists.
os.makedirs(os.path.join(OUT, "brand"), exist_ok=True)
with open(os.path.join(OUT, "brand", "tokens.css"), "w", encoding="utf-8") as f:
    f.write(_tokens)

# The same palette with every name prefixed. The apps already define --ink,
# --card and --plum for themselves, so the unprefixed file would collide with
# them - and aliasing a name to itself is circular and silently unsets it.
# This variant is what the apps vendor.
_prefixed = re.sub(r"--(?!nae-)([a-z][a-z0-9-]*)", r"--nae-\1", _tokens)
with open(os.path.join(OUT, "brand", "tokens-prefixed.css"), "w", encoding="utf-8") as f:
    f.write("/* Generated from tokens.css by the website build. Do not edit:\n"
            "   change the palette in nae-site/build/tokens.css. */\n\n" + _prefixed)


# The page list behind the account page's "Ask for a site change" picker: every
# page this build writes, with its title, the site's own pages first.
_titles = {p: t for p, t, _, _ in ALL}
_site_pages = sorted(((p, _brand_text(re.sub(r"\s*\|\s*NAE\b.*$", "", _titles.get(p, p))).strip() or p) for p, _ in docs),
                     key=lambda x: (x[0] not in GENERATED, x[1].lower()))
with open(os.path.join(OUT, "site-pages.json"), "w", encoding="utf-8") as f:
    json.dump([{"path": p, "title": t} for p, t in _site_pages], f, ensure_ascii=False, separators=(",", ":"))

written = 0
for path, doc in docs:
    d = os.path.join(OUT, path.strip("/"))
    os.makedirs(d, exist_ok=True)
    open(os.path.join(d, "index.html"), "w", encoding="utf-8").write(rebase(relink(brand_inc(doc, path))))
    written += 1

# Every address each course has been published at (see MOVED above). Committed
# with public/ so the next build knows where a renamed course used to live;
# assets/.assetsignore keeps it off the live site.
with open(os.path.join(OUT, _ADDR_FILE), "w", encoding="utf-8") as fh:
    json.dump({"about": "Every address each course id has been published at, oldest first. "
                        "Written by build/build.py; old addresses are answered with a 301 "
                        "to the current one. Do not edit by hand.",
               "courses": {k: COURSE_ADDRESSES[k] for k in sorted(COURSE_ADDRESSES)}},
              fh, indent=1, ensure_ascii=False)
    fh.write("\n")

# Served for any URL that matches no page. Without it the host decides, and a
# host that answers an unknown path with the home page tells a search engine
# every wrong URL is a real page. Written as a bare file, not a directory, and
# kept out of the sitemap and the link check because nothing links to it.
_404 = shell(
    f"Page not found | {SITE['short']}",
    "That page is not here. Browse the courses, the studios, or the journal.",
    "/404.html",
    '<div class="wrap pad"><p class="eyebrow">404</p>'
    '<h1 style="margin-bottom:.7rem">That page is not here</h1>'
    '<p class="lede" style="margin-bottom:1.6rem">It may have been retired, or the '
    'address may have a typo in it. These are the places most people are heading.</p>'
    '<div class="two"><div class="stack">'
    '<a class="crow" href="/courses/"><div><h2>All courses</h2>'
    '<p>Every programme, with hours, fees and what the kit contains&hellip;</p></div></a>'
    '<a class="crow" href="/locations/"><div><h2>Studios</h2>'
    '<p>Where we teach, and which courses run at each one&hellip;</p></div></a>'
    '<a class="crow" href="/blog/"><div><h2>Journal</h2>'
    '<p>News and notes from the studios&hellip;</p></div></a>'
    '<a class="crow" href="/contact/"><div><h2>Contact</h2>'
    '<p>Book a call, or ask us a question&hellip;</p></div></a>'
    '</div></div></div>')
if check(_404, strict=True, path="/404.html")[0]:
    raise SystemExit("the 404 page itself trips the compliance gate")
open(f"{OUT}/404.html", "w", encoding="utf-8").write(rebase(relink(brand_inc(_404))))


open(f"{OUT}/sitemap.xml","w").write(
  '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
  + "".join(f"  <url><loc>{SITE['url']}{p}</loc></url>\n"
              for p in sorted(p for p, _ in docs)
              if p not in CANONICAL and p not in NOINDEX and p not in COPIED) + "</urlset>\n")
# Content Signals (contentsignals.org): how the site may be used once read.
# search=yes - list and link it in search results. ai-input=yes - AI assistants
# may read a page to answer someone's question about courses, which is how
# people now find a school. ai-train=no - not for training models. A signal
# states a preference; it does not block a crawler.
open(f"{OUT}/robots.txt","w").write(
    "User-agent: *\n"
    "Content-Signal: search=yes, ai-input=yes, ai-train=no\n"
    "Allow: /\n"
    f"Sitemap: {SITE['url']}/sitemap.xml\n")

if REDIRECTS and not BASE:
    with open(os.path.join(OUT, "_redirects"), "w", encoding="utf-8") as fh:
        fh.write("# Generated from content/redirects.csv by build/build.py. Edit that file, not this one.\n")
        # Most old addresses end in "/", and a link, an ad or a typed address
        # often leaves it off (/scholarship); that form answered 404. Every
        # rule that ends in "/" also gets its bare twin, same target, same
        # status - unless the list already has a rule for it. "/" itself has
        # no twin. Worker tests check the pairs (worker/test/redirects.test.mjs).
        for _a, _b in REDIRECTS.items():
            fh.write(f"{_a} {_b} 301\n")
            _twin = _a.rstrip("/")
            if _a.endswith("/") and _twin and _twin not in REDIRECTS:
                fh.write(f"{_twin} {_b} 301\n")

gen_n = len(PAGES)
print(f"generated from data : {gen_n}")
print(f"migrated editorial  : {written - gen_n + len(quarantined)}")
print(f"total written       : {written}")
print(f"refused by the gate : {len(refused)} (excluded from the index, so no dead links)")
for r in refused: print(f"    {r}")
print(f"quarantined at write: {len(quarantined)}")
for p, b in quarantined[:8]: print(f"    {p}  ->  {b}")
print(f"domain              : {SITE['url']}")
if LEGACY:
    print(f"old site still up   : {LEGACY} - {len(COPIED)} copied pages name it as the original, "
          f"{len(_listings)} journal listings kept out of search")
print(f"redirects           : {len(REDIRECTS)}" + ("" if BASE else " (public/_redirects)"))
for r in retargeted: print(f"    course page gone, now sent to /courses/: {r}")
print(f"withheld on purpose : {len(withheld)}")
for p in withheld: print(f"    {p}  ->  {WITHHELD[p]}")
review = [(p, w) for p, ws in warned for w in ws if str(w[0]).startswith("review: ")]
print(f"journal to review   : {len({p for p, _ in review})} pages (wording the gate refuses on data pages)")
if os.environ.get("NAE_REVIEW_OUT"):
    with open(os.environ["NAE_REVIEW_OUT"], "w", newline="", encoding="utf-8") as fh:
        wr = csv.writer(fh); wr.writerow(["page", "rule", "words found"])
        for p, (label, words) in review: wr.writerow([p, label.replace("review: ", ""), "; ".join(words)])
    print(f"    written to {os.environ['NAE_REVIEW_OUT']}")
print(f"pages with warnings : {len(warned)}")
for p, w in warned[:6]: print(f"    {p}  ->  {w}")
print(f"skill tags          : {len(COURSES) - len(UNTAGGED)} of {len(COURSES)} courses tagged, "
      f"{len(ALL_SKILLS)} skills (build/skills.py)")
for n in UNTAGGED: print(f"    no tags yet - add a line for it: {n}")
for i in STALE_TAGS: print(f"    tags for a course that is no longer in the catalogue: {i}")
_have = sum(1 for x in [media_url(_section("home").get("video"), "video"),
                         media_url(_section("home").get("poster"))] + [studio_photo(l) for l in LOCS] if x)
for _n in PROFILE_NOTES: print(f"profile sections waiting: {_n}")
print(f"photos and video    : {_have} in place, {len(team_people())} team members listed"
      + ("" if MEDIA else " (no content/media.json)"))
for n in sorted(set(MEDIA_NOTES)): print(f"    {n}")
print(f"course pages moved  : {len(MOVED)}" + (" (301s in public/_redirects)" if MOVED and not BASE else ""))
for a, b in sorted(MOVED.items()): print(f"    {a} -> {b}")


print(f"checkout prices     : {write_checkout_prices()}")
print(f"booking config      : {write_booking_config()} courses")
print(f"careers             : {write_careers()} open postings")
print(f"classes             : {write_classes()} bookable dated classes")
if over:
    print(f"course cap warnings : {len(over)} (build not blocked)")
    for c, why in over:
        print(f"    {c['name']} - {'; '.join(why)}")
    print('    set "capAck": true on a course in nae-data to allow it deliberately')
if acked:
    print(f"cap allowed on purpose: {len(acked)} — {', '.join(acked)}")
