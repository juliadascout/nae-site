# Weekly ROI sheet

A Google Sheet for Kalleigh, Isha and Jeff that adds a row every Monday:
ad spend, website visitors, new leads, enrolments and revenue (in total and
from Meta ads), and classes and students per class. Proposal:
https://claude.ai/artifact/B1kzjZP5TZXtPP7b4Nn8X4

## Where the numbers come from

| Numbers | Source | How |
|---|---|---|
| Leads, enrolments, revenue, refunds, classes, students | NAE sales database (D1 `nae-enrolments`) | `GET /api/roi/weekly` on this site (`worker/roi.js`), counts only |
| Channel of each lead and sale | The visitor's browser (`assets/src.js`), Stripe's "How did you hear about us?", the Contact form | `worker/channel.js`, saved on `leads` and `enrolments` (migration 0008) |
| Visitors, paid-social sessions | Google Analytics 4 | The sheet's script, through Google's Analytics Data service |
| Meta spend | Meta Marketing API, or Isha in the "Ad spend" tab | The sheet's script |
| Google Ads and other spend | Isha, in the "Ad spend" tab | typed |

## Setting it up (once)

1. **Website key.** Make a long random key and set it on the site's Worker:
   `npx wrangler secret put ROI_TOKEN`. Until it is set, `/api/roi/weekly` answers 404.
2. **The script.** In the sheet: Extensions > Apps Script. Paste `Code.gs`.
   In Project Settings tick "Show appsscript.json manifest file", and paste
   `appsscript.json`. Save, then reload the sheet: a **ROI** menu appears.
3. **ROI > Set secrets**: paste the website key. A Meta token is optional (below).
4. **Settings tab**: fill in the GA4 property ids (Analytics > Admin > Property
   details: a number, not the G- measurement id). The account that runs the
   script must be able to read both properties.
5. **ROI > Turn on the Monday update.** **ROI > Rebuild every week from the start**
   fills in every week since the first one.

## Meta spend without typing it

Someone with admin on the Meta ad account makes a system user (Business
settings > Users > System users), gives it the ad account with "View
performance", and generates a token with `ads_read`. Paste it in ROI > Set
secrets, and put the ad account number in the Settings tab. Without a token
the "Ad spend" tab is the source: one row per week, typed on Monday.

## Telling Meta ads from posts

Facebook adds `fbclid` to every link clicked on it, ads and free posts alike,
so an ad is only counted as an ad when its link carries
`utm_medium=paid`. In Ads Manager, each ad's **URL parameters** field:

    utm_source=facebook&utm_medium=paid&utm_campaign={{campaign.name}}

(`utm_source=instagram` for Instagram-only ads is fine too.) Links in free posts
and the Instagram bio can carry `utm_source=instagram&utm_medium=social`, or
nothing.

## What counts

- **New leads**: people first seen that week, from any form or checkout. Not
  old contact lists brought in, not staff test purchases.
- **Enrolments / revenue**: paid on the website that week, after HST, less
  sales refunded since. Test purchases are left out.
- **Other payments**: e-transfers and invoices that staff marked paid in the
  apps. They have no channel.
- **Classes**: booked sessions that week, one per course, place and start
  time; students counted once each. Test bookings left out.
- Weeks before the channel tracking went live show channels as
  "Direct / unknown". That is missing data, not a result.
