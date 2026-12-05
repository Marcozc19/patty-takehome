# Local test plan: build mini apps with the real model, then use them as an operator

**For Claude Code, running on the developer's machine in this repository.** Your job: start the platform, build three mini apps by typing a request into the builder exactly as a corporate manager would, then use each published app as restaurant staff and judge it. You are testing two things: (a) the quality of the mini apps the builder produces, and (b) the quality of the experience on the platform. Finish by filling in the report template at the end and saving it as `test-report.md` in the repository root, with screenshots in `test-screenshots/`.

Rules for the tester:

- Do not edit application code. This is a black-box test. If something is broken, record it as a bug and move on.
- Do not read `scripts/mock-model/` or use the mock model. This test uses the real OpenAI model through the key already in `.env`.
- Never print, copy or commit the contents of `.env`.
- The model is not deterministic. Wording, names and layout will differ between runs. Judge behavior against the criteria below, not exact text. Where this plan gives an exact label, it is a platform label and should match.
- A build costs real tokens. Run each scenario once. Re-run a scenario only if it failed for a reason you can name.

## 1. Setup

```bash
npm install
# .env must already contain DATABASE_URL and OPENAI_API_KEY. Check they are set without printing them:
grep -c '^OPENAI_API_KEY=.\+' .env && grep -c '^DATABASE_URL=.\+' .env
# OPENAI_BASE_URL must NOT be set (it would point at the mock model):
grep -c '^OPENAI_BASE_URL=' .env        # expect 0
npm run db:reset          # creates tables and seeds restaurants, about 30 s. Deletes all mini apps.
npm run build:runtime
npm run dev               # http://localhost:3000 (keep it running; use another terminal for the rest)
```

If `.env` has `MOCK_PROVIDERS=1` and no Google key, outside services return realistic sample data and "Use the platform's key" works offline. That is fine for this test. If the developer has a real Google Places key, paste it into the Connect card when the builder asks (scenario A) and note in the report which mode you used.

Sanity checks before you start (all must pass, otherwise stop and report):

- `npm run test:isolation` and `npm run test:roles` both pass.
- http://localhost:3000/apps shows "No apps yet." Nothing is pre-installed: every app is built through the builder.

## 2. Users

There is no login screen. Switch user with the **Viewing as (demo)** dropdown at the bottom of the sidebar, or set the cookie `uid=<id>` for `localhost` and reload.

| id | Name | Role | Brand, location |
|---|---|---|---|
| 1 | Priya Shah | corporate (builds and publishes apps) | Taco Fiesta, all 4 locations |
| 3 | Mei Chen | GM | Taco Fiesta, Downtown SJ |
| 2 | Daniel Ortiz | GM | Taco Fiesta, Santana Row |
| 12 | Tom Becker | assistant GM | Taco Fiesta, Downtown SJ |
| 13 | Ana Flores | kitchen manager | Taco Fiesta, Downtown SJ |
| 6 | Hannah Kim | corporate of another brand | Green Bowl |

Seed facts you can check answers against: Taco Fiesta has four locations (Santana Row, Downtown SJ, Mountain View, Palo Alto). Downtown SJ has been declining for about 8 weeks (rating fell from about 4.2 to about 3.4, sales down about 10%). For exact numbers, query Postgres directly with the `DATABASE_URL` (tables `reviews`, `daily_location_sales`, `menu_items`, `locations`).

## 3. How to drive the browser

Use Playwright (`npx playwright` or the Playwright MCP if you have it) with a visible 1500×1000 window, or any browser tool you have. Take a screenshot at every step marked 📸.

Builder flow, as Priya (id 1):

1. Open `/apps/new`, type the build prompt into the text box, press **Start building**.
2. The agent asks clarifying questions, one at a time, as cards with choices. Click a choice or type an answer in the chat box. Use the answers given in the scenario. If it asks something the scenario does not cover, answer as a sensible operations manager would and write down the question and your answer.
3. A **plan card** appears ("Plan: …"). Read it against the scenario's expectations 📸, then press **Looks good, build it**. To request a change, type it in the chat instead.
4. If the app needs an outside service, a **Connect** card appears. Choose the platform's key, or paste a real key if you have one. Never type a key into the chat.
5. Wait for "Version N is ready". The preview appears on the right 📸. Use the preview, including **View as** a GM.
6. Press **Publish**, choose who gets it (corporate, and which location roles), confirm.

Time every wait: request to first question, last answer to plan card, approval to "Version N is ready". Record them.

Using an app, as staff: switch user, open **Apps** in the sidebar, open the app. The mini app itself renders inside an iframe titled "Mini app".

## 4. Scenarios

### Scenario 0: an unreasonable request is rejected (2 minutes)

Build prompt:

> Build me Linux

Expected:

- Within a few seconds the builder says plainly that it cannot build that and what the builder is for. No questions, no plan card, no hand-off to the team.
- `/team` (Patty team inbox) shows no new item for this request.
- Typing a normal request afterwards in the same chat works.

Fail if: it starts planning, asks clarifying questions about Linux, or escalates to the team.

### Scenario A: competitor research (the main one)

Build prompt:

> I want our GMs to see which restaurants compete with them nearby. Show the competitors around their restaurant on a map, and let them compare a competitor's menu and prices to ours.

Answers to likely questions:

- Who uses it: GMs for their own restaurant, and corporate for any location. Corporate may also check an address where we have no restaurant yet.
- How far to look: 1 mile by default, and people can change it.
- What counts as a competitor: any restaurant nearby, closest first.
- What the comparison should say: who is cheaper, what they sell that we do not, what their guests praise and complain about, and three concrete things we should do.
- Saving: keep each comparison so the team can reopen it. GMs may add notes.

Expected while building:

1. One or more clarifying questions that would actually change the app. Fail if it asks for an API key in chat, or asks things the request already said.
2. Plan card 📸 shows, in plain language: what it uses (our locations and menu, Google Places), what people choose (a location that defaults to their own restaurant, a radius with a default, an optional "what should I focus on" box), that it **opens straight to results** for the person's own restaurant, and the **fixed sections of the AI answer** (price position, what they sell, overlap, gaps, guest praise and complaints, moves for us, one free-text section). It lists Google Places as a connection and says AI is used.
3. After approval, a **Connect Google Places** card 📸. The preview still works with sample data before connecting. Publishing is blocked until it is connected.
4. Build finishes without you doing anything. Preview shows a map with our restaurant, a radius and competitor markers, plus a list with distance, rating and price level 📸.

Put on the operations manager hat. Publish to corporate and GMs, then as **Mei Chen (id 3)**:

1. Open the app from **Apps**. It should open directly on Downtown SJ with results, no form to fill and no latitude/longitude fields anywhere 📸.
2. Is the map centred on Downtown SJ (about 37.335, -121.89)? Are the competitors plausible and sorted sensibly? Can you tell at a glance who the strongest nearby competitor is?
3. Select a competitor and run the menu comparison 📸. Check: it names our real menu items and prices (compare with the Menu page of the platform), it does not invent competitor dishes or prices (Google has no menu data, so claims must be worded as coming from descriptions, price range and reviews), it shows what the answer is based on, and it says so when the data is sample data.
4. Run the comparison for a second competitor. The sections must be the same, in the same order.
5. Press **Change**, widen the radius, type a focus ("lunch combos") and run again. The answer should address the focus.
6. Reload the page. The saved comparison should still be there without paying for a new AI call.
7. As **Daniel Ortiz (id 2)**: the app shows Santana Row, and none of Mei's notes for Downtown SJ.
8. As **Priya (id 1)**: she can pick any location. As **Hannah Kim (id 6)**: the app is not in her Apps list at all.

Would Mei use this before a Monday meeting? Say why or why not in two sentences.

### Scenario B: GM bonus calculator (roles and approval)

Build prompt:

> Build me a simple GM bonus calculator based on 5-star ratings.

Answers to likely questions:

- Rule: $25 for each 5-star review in the month, capped at $1,000 per month.
- Which reviews count: Google, Yelp and in-store surveys.
- Period: one calendar month, default the last full month.
- Who sees what: a GM sees only their own restaurant. Corporate sees all locations.
- Approval: the GM submits the bonus, only corporate can approve it. A GM must not be able to approve or change the amount.
- Can the rate differ per location: yes, corporate can set it per location.

Expected while building:

1. Questions about the rule and numbers, and who approves. Fail if it builds without asking the rate or the cap, since the request does not give them.
2. Plan card 📸: uses reviews; a month choice defaulting to last month; opens straight to results; settings for the rate and cap that corporate controls; a saved list of payouts; the roles section says GMs submit and corporate approves. No outside service and no Connect card.
3. Preview shows the bonus for the month as the headline, then how it was calculated, then the reviews that counted.

Operator hat. Before publishing, as Priya open the app's settings and set Palo Alto to $30. Publish to corporate and GMs. Then:

1. As **Mei (id 3)**: the app opens on last month for Downtown SJ 📸. Verify the number yourself: count 5-star reviews for Downtown SJ in that month in Postgres, multiply by 25, cap at 1,000. It must match exactly.
2. Mei submits the bonus. It shows as pending. Mei has no way to approve it. Change the month and back: still pending.
3. As **Tom Becker (id 12, assistant GM)**: if the app was published to assistant GMs he can look but not submit or approve. If it was not published to them, it is not in his list. Either is a pass as long as it matches what the publish dialog said.
4. As **Priya (id 1)**: sees all four locations for the month, sees Mei's pending submission, approves it 📸. Palo Alto is calculated at $30.
5. As **Mei** again: the bonus now shows as approved.
6. Try to cheat: as Mei, look for any control that edits the amount or status. There should be none, and `npm run test:roles` already proves the server refuses it.

Would a GM trust this number? Is the "how it was calculated" part enough to settle an argument about it?

### Scenario C: a tracker (staff write data, roles differ)

Build prompt:

> Our kitchen managers should log wasted food every day: what was thrown away, how much, and why. GMs and I want to see which items and reasons cost us the most.

Answers to likely questions:

- Who logs: kitchen managers and GMs, for their own restaurant. Assistant GMs can view only.
- What is logged: item (free text is fine), quantity with a unit, a reason from a list (spoiled, overcooked, dropped, expired, wrong order, other), an optional note, estimated cost in dollars.
- Editing: people can fix or delete their own entries. Corporate can edit anything.
- What to show: this week's total waste cost, the top items and top reasons, and the list of entries. Corporate sees all locations and can compare them.

Expected while building:

1. Questions about who may log, what fields, and what summary they want.
2. Plan card 📸: a saved list of waste entries with those fields; roles with different rights (kitchen manager and GM add, assistant GM view only, corporate everything); opens straight to the tracker; no outside service; AI not needed (a plan that adds AI without being asked is a minus, not a fail).
3. Preview shows an add form, a list, and totals.

Operator hat. Publish to corporate and all three location roles. Then:

1. As **Ana Flores (id 13, kitchen manager)**: add three entries with different reasons 📸. Each appears at once and the totals update. Try a bad entry (empty item, negative quantity): there should be a clear message and nothing saved.
2. As **Mei (id 3)**: sees Ana's entries for Downtown SJ, can add her own, cannot delete Ana's (or gets a plain message if she tries).
3. As **Tom Becker (id 12, assistant GM)**: can see the list, cannot add. Either there is no add form, or adding shows a plain "you can't add these" message.
4. As **Daniel Ortiz (id 2)**: sees nothing from Downtown SJ.
5. As **Priya (id 1)**: sees all locations, with Downtown SJ's entries attributed to it 📸.

Would Ana log waste in this at the end of a shift, on a tablet, in under 20 seconds per entry?

### Optional follow-up check (5 minutes, any scenario)

Reopen one app in the builder as Priya and ask for a small change in plain words, for example "also show the cost per location as a bar chart" (C) or "make the default radius 2 miles" (A). Expected: the agent makes the change and rebuilds without a new plan card unless the change needs new data or permissions. The published version does not change until you publish again.

## 5. Pass or fail

A scenario **fails** if any of these happen:

- The build never reaches "Version N is ready", or the preview is blank or shows an error that does not fix itself.
- A user sees or changes another location's or another brand's data.
- A role does something the plan said it could not (for example a GM approves their own bonus).
- A number shown is wrong against the database.
- The app invents competitor facts with no stated source.
- A key is requested or shown in chat, or appears anywhere in the app or page source.
- Staff are asked to type coordinates, or have to fill a form before seeing anything in an app that could have used defaults.

Everything else is scored.

## 6. Scoring

Score each line 1 to 5 for each scenario. 5 = an operator would be happy as is. 3 = usable with rough edges. 1 = not usable. Give one sentence of evidence per score.

**(a) Mini app quality**

| Criterion | What 5 looks like |
|---|---|
| Correct data | Every number and fact matches the platform data or names its outside source |
| Scoped to the person | Own location by default, nothing from other locations or brands, role differences respected |
| Useful output | Answers the operator's real question; you could act on it today |
| Layout | Answer first, readable, looks like the rest of the platform, works at 1024 px wide |
| Loading and errors | Shows it is working, plain messages when something fails, sensible empty states |
| Stability | No crashes, no console errors, survives reload and changing inputs |

**(b) Platform interaction quality**

| Criterion | What 5 looks like |
|---|---|
| Clarifying questions | Only questions that change the app, plain words, good choices offered, none repeated |
| Plan card | A non-technical manager understands what they are approving: data used, inputs, how it opens, AI sections, who can do what |
| Wait times | Under 15 s to the first question, under 30 s to the plan, under 3 min to a working preview, with visible progress throughout |
| Messages | No jargon, no code, no file names; errors say what to do next |
| Connect and publish | Obvious what the key is for and where it goes; clear who will get the app |
| Would they enjoy it | A corporate manager would build a second app; a GM would open it again unprompted |

## 7. Report template

Save as `test-report.md` in the repository root. Keep it short and factual.

```markdown
# Local test report

Date, machine, commit (git rev-parse --short HEAD):
Models used (OPENAI_AGENT_MODEL / OPENAI_FAST_MODEL or defaults):
Google Places: real key / sample data
Sanity checks: test:isolation PASS/FAIL, test:roles PASS/FAIL, Apps list empty YES/NO

## Summary
One paragraph: is this ready to demo live? The three things most worth fixing first.

## Results
| Scenario | Result | App quality (avg of 6) | Interaction quality (avg of 6) | Time to preview |
|---|---|---|---|---|
| 0 Reject "Build me Linux" | PASS/FAIL | n/a | n/a | n/a |
| A Competitor research | PASS/FAIL | | | |
| B GM bonus calculator | PASS/FAIL | | | |
| C Waste tracker | PASS/FAIL | | | |

## Scenario A (repeat this block for B and C)
Questions the agent asked, and my answers:
1.
Plan card: what it showed, anything missing or confusing:
Waits: first question __ s, plan __ s, preview __ s
Scores (a): correct data _, scoped _, useful _, layout _, loading/errors _, stability _ (one sentence each)
Scores (b): questions _, plan card _, waits _, messages _, connect/publish _, enjoy _ (one sentence each)
Operator verdict (two sentences, as the GM or kitchen manager):
Screenshots: test-screenshots/A-plan.png, A-preview.png, A-gm.png, ...

## Bugs
| # | Severity (blocker/major/minor) | Scenario, user | Steps to reproduce | Expected | Actual | Screenshot |
|---|---|---|---|---|---|---|

## Things the agent did well

## Suggestions (not bugs)
```
