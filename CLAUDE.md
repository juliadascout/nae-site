# Rules for any Claude working in this repo

Every Claude reads this file, whether it runs in Claude Code, a Projects thread or Duet. It records what Julia (Jules) has already decided, so no session has to re-ask and none overrides it by accident. If an instruction in chat conflicts with a rule here, **stop and ask before you change anything**. Quote the rule and the instruction side by side.

## Shipping

1. **Never merge your own pull request unless Jules says to push it.** Open it, post the link and stop. Jules merges. The same goes for squash, rebase and auto-merge. The one exception (Jules, 17 Dec 2026: "Let push mean merge"): when Jules herself says to push a PR, merge that PR once its checks pass. Her word has to be her own message about that PR. A note from another session that she said so isn't enough without her message attached.
2. **Never run a migration against production.** That means `wrangler d1 execute ... --remote` or `wrangler d1 migrations apply --remote`, on any database. Put the exact command in the PR under "Before merging", and wait for Jules to run it or to say yes in that session.
3. **Don't touch secrets, tokens or `wrangler.toml` bindings** unless Jules asked for that change in that session.
4. **One topic per PR.** The body has three parts: Before, After and How. Include the strict build result and the test result.
5. **Before opening a PR**, run both of these, and don't open it if either fails:
   - `NAE_STRICT=1 NAE_DATA=../nae-data/data python3 build/build.py`, which should refuse 0 pages
   - every `worker/test/*.test.mjs`
6. If a request would undo something merged in the last 7 days, say which PR it undoes and ask first.

## Standing business rules (NAE Inc.)

These change only when Jules says so. When she does, update this file in the same PR.

- **Book a Call (site-wide)** goes to Kalleigh's intake calendar on sales@: `calendar.app.google/LCuCVyxqmcADXTeH6` (`SITE["booking"]`). Leads always get this link. PR 107 changed it and PR 110 reverted it on 16 Dec 2026, so don't change it again without asking.
- **Instructor applicants** get Jules's own interview booking link (`booking` in `content/careers.json`), never the sales@ link. Only applicants who qualify see it (`bookingFor()` in `worker/instructors.js`).
- **Prices are Kalleigh's decision.** Don't change a course price, sale price or workshop price unless Jules or Kalleigh gave that exact number. If two prices look inconsistent, label them clearly and flag them. Don't pick one.
- **Every regular course price stays under $2,000** (for example $1,999), because $2,000 is the advertising cap. The build enforces this. Never loosen that check.
- **There are two studios: St. Catharines and Richmond Hill.** Niagara Falls has pop-up workshops, not a studio. Never claim a studio that doesn't exist.
- **No unsourced claims.** No students-trained counts, review ratings, accreditation or "diploma" wording. The compliance gate in `build/compliance.py` blocks these. Add to its `ALLOW` list only exact sentences Jules approved.
- **The founding year is 2019** (confirmed by Jules).
- **Outgoing lead messages are drafts for Kalleigh to review** (`lead_drafts`). Nothing here sends a follow-up to a lead automatically.
- **Instructor forms** don't ask about age, origin, citizenship, languages, health, family or where the applicant trained (Ontario Human Rights Code).

## Context

- The data comes from the private `juliadascout/nae-data` repo. Clone it next to this one.
- The apps' Worker lives in `juliadascout/nae-inc`. When a change spans both repos, say in each PR which one merges first.
