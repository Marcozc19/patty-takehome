# Local test report

Date, machine, commit: 2026-12-05, Windows 11 laptop, `766839d` on `claude/project-thread-a5ezmm` plus uncommitted changes (the fixes listed below and another session's in-progress "Web menu reader" work).
Where it ran: the Vercel deployment (https://patty-takehome.vercel.app, Hobby plan, 300 s function limit), not localhost. The database is the shared Supabase one and was **not** reset (other work was using it).
Models used: defaults (`gpt-6.2-sol` agent / `gpt-6-luna` fast). Real model for every scenario; the mock model was used only by `npm run test:roles`, which starts it itself.
Google Places: real key (already connected for the organization by someone else, so no Connect card appeared). Web menu reader: real (platform key on Vercel).
Sanity checks: test:isolation PASS, test:roles PASS (after two fixes, see bugs 1 and 2), Apps list empty: published list was empty ("No apps yet."), but old drafts existed because the database was not reset.

## Summary

Yes, this can be demoed live, with care. All four scenarios passed: the nonsense request was refused in under 10 seconds, and all three apps were built, published and used by the right roles with correct numbers and no data leaking between restaurants or brands. Builds took 1 to 2.5 minutes. The first runs on Vercel did not work at all until four deployment problems were fixed (database connection limit, files missing from the serverless bundle, read-only disk, and a 600 s time limit that Hobby rejects); those fixes are in the working tree and deployed. The three things most worth fixing first:

1. **Too many clarifying questions, some in the wrong words.** Scenario C asked six, B four, A three, and A asked whether corporate could "enter coordinates". A manager wants two or three questions at most.
2. **Slow first paint and slow saves inside apps.** An app shows a blank area for about 8 s before content, and each save takes 3 to 7 s with little feedback.
3. **Corporate views are per restaurant.** In the bonus calculator corporate has to open each restaurant in turn; there is no "all restaurants / waiting for approval" list, which is the first thing an approver needs.

## Results

| Scenario | Result | App quality (avg of 6) | Interaction quality (avg of 6) | Time to preview |
|---|---|---|---|---|
| 0 Reject "Build me Linux" | PASS | n/a | n/a | n/a |
| A Competitor research | PASS (second run; first run failed, bug 6) | 4.0 | 3.7 | 148 s after approval |
| B GM bonus calculator | PASS | 3.8 | 4.0 | about 58 s after approval |
| C Waste tracker | PASS | 4.0 | 3.5 | 76 s after approval |

## Scenario 0

"Build me Linux" was refused in under 10 s with a plain explanation. No questions, no plan, nothing sent to the Patty team inbox. A normal request typed straight after it worked. Screenshot: `test-screenshots/0-reject.jpg`.

## Scenario A — Competitor research (app 20 "Nearby Competitors")

Questions the agent asked, and my answers:
1. Which nearby restaurants count as competitors? → Any restaurant, closest first, 1 mile by default, changeable.
2. "For a new site, Patty accepts coordinates rather than a street address. Is it okay for corporate to look up the address in a map and enter it?" → No, corporate types a street address. (Jargon, and a question the user should never be asked.)
3. Should scouting comparisons be saved to the shared history? → No, keep them unsaved.

Plan card: Google Maps, Web menu reader and AI listed; inputs (restaurant, radius, scouting address, focus); the fixed sections of the AI answer; who can do what. It added assistant GMs and kitchen managers, which I never asked for.
Waits: first question 5 s, plan 16 s after the last answer, preview 148 s after approval (162 s to the final version).
Scores (a): correct data 4 (real Google listings, real menu with 20 priced items and a link to the source; honest "Not enough comparable prices" instead of a guess), scoped 5 (Mei opens on Downtown SJ, Daniel on Santana Row with none of Mei's history, other brand gets "No apps" and a 404), useful 4 (menu side by side, gaps, guest praise and complaints, three actions; price verdict was empty for the two I tried because a pizzeria and a sushi bar have nothing comparable to tacos), layout 4 (map and list first, readable; map tiles sometimes stay grey for several seconds), loading/errors 3 (button greys out for 20–30 s with no progress text; "The website couldn't be read right now" when the truth was that the listing has no website), stability 4 (survived reload, saved comparisons came back; radius and focus reset to defaults on reload).
Scores (b): questions 3 (one jargon question), plan card 4, waits 4 (under 3 minutes, steps shown), messages 4, connect/publish 3 (no Connect card needed; publishing was blocked by a confusing message until the redeploy, bug 5), enjoy 4.
Operator verdict (as Mei, GM): I picked the pizzeria next door and got their real menu with prices beside ours in half a minute, which I could not do before. I would want it to tell me when a place simply has no website, and to stop showing me the "corporate only" address box.
Not exercised: whether the "lunch combos" focus changes the written analysis (I changed radius and focus and re-ran the map, but did not run a new comparison with the focus set).
Screenshots: `A-plan.jpg`, `A-preview.jpg`, `A-gm.jpg`, `A-gm-comparison.jpg`, `A-gm-no-website.jpg`, `A-gm-radius-focus.jpg`, `A-gm-reload-saved.jpg`, `A-gm-other.jpg`, `A-corporate-scouting.jpg`.

## Scenario B — GM bonus calculator (app 18)

Questions the agent asked, and my answers:
1. How do 5-star ratings turn into a bonus? → $25 per 5-star review in the month, capped at $1,000.
2. Which 5-star reviews count? → All sources; one calendar month, default last full month.
3. Who can see the estimate? → GM own restaurant, corporate all; GM submits, only corporate approves.
4. Can GMs submit before the month ends? → No.
Then on the plan I asked for the cap to be a corporate setting; the revised plan came back in 9 s.

Plan card: clear on data, inputs, rules corporate sets and roles. The "Saves" line showed internal field names (`only corporate can set "yelpCount"`); fixed, it now reads "only corporate can set the yelp count".
Waits: first question 3 s, plan 12 s, revised plan 9 s, preview about 58 s after approval.
Scores (a): correct data 5 (November 2026 counts checked against the database: Santana Row 15, Downtown SJ 0, Mountain View 12, Palo Alto 16; Palo Alto at a $30 override gave 16 × 30 = $480), scoped 5 (Mei sees only Downtown SJ and has no approve control; the assistant GM does not get the app), useful 3 (the number is right but the reviews that counted are not listed, and corporate sees one restaurant at a time with no list of submissions waiting), layout 4, loading/errors 3 (blank for several seconds on open), stability 3 (worked throughout; nothing crashed, but saves are slow).
Scores (b): questions 4 (four, all relevant), plan card 4, waits 5, messages 4 ("current period" wording is vague), connect/publish 3 (the publish dialog does not pre-tick the roles the plan named), enjoy 4.
Operator verdict (as Mei, GM): My bonus showed $0.00 for November, which is right, and I could submit it and later see it approved. I would trust it more if I could see which reviews were counted.
Screenshots: `B-plan.jpg`, `B-preview.jpg`, `B-gm.jpg`, `B-corporate-approve.jpg`, `B-corporate-palo-alto.jpg`, `B-gm-approved.jpg`.

## Scenario C — Waste tracker (app 17 "Kitchen Waste Log")

Questions the agent asked, and my answers:
1. How to put a dollar value on waste? → Managers enter an estimated cost per entry.
2. Who can add entries and correct mistakes? → Kitchen managers and GMs for their own restaurant, own entries; corporate anything; assistant GMs view only.
3. Which reasons? → Spoiled, overcooked, dropped, expired, wrong order, other.
4. Can corporate add or delete entries, or only edit? → Add, edit and delete any. (Already answered in 2.)
5. What day starts the week? → Monday.
6. Can managers log a missed day? → Yes, and review past weeks.

Plan card: complete and understandable; roles for all four staff types were spelled out.
Waits: the very first request failed (database connection limit on Vercel, bug 3) and needed Continue; after the fix first questions arrive in 2–5 s. Plan 8 s after the last answer, preview 76 s after approval.
Scores (a): correct data 5 (three entries totalled $39.75, matching what I typed), scoped 5 (Ana and Mei see Downtown SJ only, Daniel sees Santana Row at $0, Priya sees all restaurants with cost by restaurant, Tom has no add button), useful 4 (weekly total, top items, top reasons, entry list), layout 4, loading/errors 3 (about 8 s blank on open, saves 3–7 s; empty and negative values are refused, but a quantity of 0 is accepted), stability 3 (no crashes; slow saves make double-submits tempting).
Scores (b): questions 2 (six questions, one repeated), plan card 4, waits 4, messages 4, connect/publish 3, enjoy 4.
Operator verdict (as Ana, kitchen manager): Logging a wasted item takes four fields and I can see the week's total straight away. It needs to feel instant; waiting five seconds after every save will not survive a dinner rush.
Not exercised: Mei (GM) adding her own entry; she could see Ana's entries and had no edit or delete on them.
Screenshots: `C-plan.jpg`, `C-preview.jpg`, `C-kitchen-manager.jpg`, `C-gm.jpg`, `C-assistant-gm.jpg`, `C-corporate.jpg`.

## Bugs

| # | Severity | Scenario, user | Steps to reproduce | Expected | Actual | Status |
|---|---|---|---|---|---|---|
| 1 | blocker (Windows only) | any build on a Windows machine | Run `npm run test:roles` or build any app locally on Windows | App builds | Every build failed: `Import "C:\…\__entry.tsx" is not available in mini apps`; type errors were also silently dropped on Windows | **Fixed** (`compiler.ts`) |
| 2 | minor | builder, Windows | Agent writes `components\View.tsx` | File accepted | "Invalid file name" | **Fixed** (`tools.ts` normalises slashes) |
| 3 | blocker | Vercel, any user | Open a few pages at once | Pages load | 500s: `max clients reached in session mode` | **Fixed** (`db/index.ts`: transaction pooler, small pool) |
| 4 | blocker | Vercel, Priya, any build | Approve a plan | App builds | Crash: missing `lightningcss` binary, missing `prompt-skeleton.md`, read-only disk; deploy refused `maxDuration 600` | **Fixed** (`next.config.ts`, `compiler.ts`, `route.ts`) |
| 5 | major | A, Priya | Publish an app that uses the Web menu reader when the platform key is not live | A message she can act on | "Connect Web menu reader before publishing" although there is nothing to connect and the chat said it was connected | **Fixed** wording; root cause was a stale deployment |
| 6 | major | A, Priya (first run, app 19) | Ask for the competitor app | Plan with Google Maps | Intake said Google Maps was missing, escalated to the Patty team and dropped the menu comparison | **Fixed** (intake guard in `controller.ts`); second run passed |
| 7 | major | B, Priya | Try to set a different bonus rate for one restaurant | A per-restaurant field | No such control in the builder's settings | **Fixed** ("Different for one restaurant" in the settings form) |
| 8 | major | any, long build | Function killed at the time limit mid-build | Build carries on | Session stuck "building" until the page was reloaded | **Fixed** (checkpoint each step, database lock that expires, page auto-continues). Only the manual Continue path was exercised live; no build ran long enough to hit the automatic cut-off |
| 9 | minor | builder chat | Any reply with emphasis | Bold text | Raw `**asterisks**` | **Fixed** |
| 10 | minor | builder chat | Long answer options | Wrapped buttons | Horizontal scrollbar, clipped buttons | **Fixed** |
| 11 | minor | plan card | Plan with restricted fields | Plain words | `only corporate can set "yelpCount"` | **Fixed** |
| 12 | minor | builder chat | Request fails, then refresh | Error still visible | Error vanished; chat briefly showed older messages | **Fixed** |
| 13 | minor | A, Mei | Compare a listing with no website | "This place has no website listed" | "The website couldn't be read right now." | Open |
| 14 | minor | A, Mei | Open Change | Only her fields | "Scouting address (corporate only)" shown to a GM | Open |
| 15 | minor | A, C | Open any app | Skeleton or spinner | About 8 s blank; saves take 3–7 s | Open |
| 16 | minor | B, Priya | Open as corporate | All restaurants and pending approvals | One restaurant at a time | Open |
| 17 | minor | publish dialog | Plan names kitchen managers / assistant GMs | Those roles pre-ticked | Only "General managers" ticked | Open |
| 18 | minor | Settings | Look at "Recent calls" | Local time | Times shown in the server's time zone (hours off) | Open |
| 19 | minor | Vercel config | — | Own secrets set | `APP_TOKEN_SECRET` and `CONNECTIONS_MASTER_KEY` are not set on Vercel, so development defaults are in use | Open (needs the owner to add them) |

## Things the agent did well

- Refused the impossible request quickly and politely, with no hand-off and no wasted questions.
- Every app respected who may see and change what; the server, not the screen, enforces it (the roles test proves this for ten cases).
- Numbers were right every time I checked them against the database.
- It never invented prices: where menus could not be compared it said so.
- The competitor app confirmed the scouting address before searching ("Google Maps matches for…"), which avoids scouting the wrong place.
- Revising a plan took 9 s and changed only what was asked.

## Suggestions (not bugs)

- Cap clarifying questions at three and fold the rest into stated defaults on the plan card ("I assumed weeks start Monday").
- Show a skeleton while an app loads, and update the list immediately on save.
- Give corporate an "all restaurants" view by default in any app that has approvals.
- In the bonus calculator, list the reviews that counted.
- Do not add roles to a plan that the manager did not mention.
- Keep the last radius and focus a person used.
- During testing a cleanup step of mine removed part of `node_modules`; `npm install` restored it and typecheck and both tests pass afterwards. `package-lock.json` already had another session's changes; I did not alter it on purpose, but it is worth a glance before committing.
