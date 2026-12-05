# Patty Mini Apps — Software Builder Tech Design (agent harness)

Dec 5, 2026 · Marco Zhuang

> **Scope of this doc.** This is the design for the **agent harness**, **scope control / escalation**, and the answers to the kickoff-call questions. Runtime, SDK, app data, secrets and auth are already built per `docs/mini-apps-tech-design.md` (approved and verified Dec 5). Where the two disagree, **`mini-apps-tech-design.md` wins** for anything already implemented. See "Reconciliation" in `CLAUDE.md`.

## Overview and goals

Mini apps let a restaurant's corporate team describe a tool in plain language and get a working, shareable app inside the Patty platform in minutes. The core design choice is to constrain the **output**, not the agent: every mini app is a fixed package (manifest + React UI + SDK calls) that runs on Patty's runtime, so security, data access, deployment and scope are enforced by the platform rather than by prompt instructions.

**Two users**

- **Builder** — someone on the corporate team. Describes the tool, connects API keys, picks who can use it, publishes.
- **Operator** — GM, assistant GM or kitchen manager on the ground team. Opens published apps from the platform sidebar; never sees the builder.

**Goals**

- A non-technical builder goes from prompt to published app without touching code.
- Generated apps can read the org's platform data and call external APIs without ever seeing another tenant's data or a raw API key.
- Every build is versioned and reversible.
- When the agent can't deliver, the Patty team finds out automatically, with full context.

**Non-goals for v1:** an IDE or code editor for builders, custom server-side code in apps, writes to core platform tables, native mobile packaging.

## Questions from the kickoff call

Each question raised in the kickoff, with the short answer and where the detail lives.

| Question | Answer | Detail |
| --- | --- | --- |
| How is the code stored? | Source files as rows in Postgres, one copy per app version; each build is an immutable bundle. | Build, deploy, runtime and access |
| How is the data stored? | Platform data stays in core tables and is read through a curated, scoped read layer. Data the app creates goes into JSONB collections in one shared `app_records` table. | Data access |
| Is a mini app allowed to connect to our database? | Read-only, and only through declared, scoped reads (see Data access). No direct connection, no writes to core tables. | Data access, Tier 1 |
| What if they want to create a table? Do we run migrations on our DB? | They declare a collection instead. It is a logical table inside `app_records`, so there are no migrations and nothing to provision. | Data access, Tier 2 |
| Do we provision databases or tables per customer? | No. One shared schema scoped by tenant. Per-app tables are a v2 option for heavy apps only. | Tradeoffs |
| How do we stop an app reading another customer's data? | Layers: the app's token is scoped to one tenant and app; the gateway only serves reads declared in the manifest; every read is filtered by tenant on the server; production adds Postgres RLS. A wrong request still returns only the caller's tenant. | Data access; Build, deploy, runtime and access |
| How do we make sure an app only shows data for the exact user? | Scope follows the signed-in user, set by the server, never by the app: tenant, location IDs and user ID come from the token per request. Location staff (GM, assistant GM, kitchen manager) get only their location. Each collection has write rules per role (who may add; edit or delete none / own / all; fields only some roles may set), enforced by the gateway. | Data access |
| How do we keep agent-written queries safe and predictable? | The agent writes no SQL. Apps call fixed, parameterised resources (`platform.data.query(resource, params)`); the manifest lists which ones, and the gateway rejects the rest. | Data access, Tier 1 |
| How do we store external API keys? Where does a custom tool's key live and how is it managed? | As a tenant-level connection, encrypted at rest. Set up from a card in the builder chat, checked on save, reusable across apps, rotated by pasting a new key. A server-side proxy adds it to each call; the browser, code and LLM never see it. | External APIs and secrets |
| How do we deploy? | Publishing moves the app's published pointer to a built version. Rollback moves it back. The bundle runs in a sandboxed iframe on an opaque origin. | Build, deploy, runtime and access |
| How does auth work? | Users sign in to the platform as usual. The platform hands the iframe a short-lived token for that user, tenant and app; the app never handles login. | Build, deploy, runtime and access |
| How do roles and sharing work? | Corporate users build. Publishing picks an audience of roles (corporate, GM, assistant GM, kitchen manager) × locations, and the app shows up for those users. Inside an app, write rules per role are in the manifest and enforced by the gateway. | Build, deploy, runtime and access |
| How does the whole thing work architecturally? | Builder UI → agent harness → compiler; published apps run in an iframe whose only exit is the gateway, which routes to platform data, app records, the secrets proxy and AI. | Architecture |
| What is the user experience? | The builder chats, approves a short plan, watches a live preview, connects keys from cards in the chat, then publishes. Operators just open the app from the sidebar. | `mini-apps-ux-design.md`; Walkthroughs |
| If someone asks for something huge ("build Linux") or gets stuck, how do we know to get involved? | Unreasonable asks ("build Linux") are simply rejected at intake with a clear message: no plan, no agent run, no hand-off. For legitimate requests, during the build, stuck signals trigger a smaller-version offer, then a row in `escalations`, which the Patty team sees in its inbox (`/team`) and, if configured, in Slack via webhook. | Scope control and human escalation |
| Does the platform exist separately from the builder? | Yes. The restaurant platform (menu, recipes, purchases, reviews, locations, seeded data) is its own app; the builder is one area in it, and mini apps run inside it. | Overview and goals |

## Architecture

```
 Browser
 ┌──────────────┐   ┌────────────────┐   ┌───────────────────┐
 │ Builder UI   │   │ Platform shell │──▶│ Mini app iframe   │
 │ chat+preview │   │ sidebar, auth  │   │ sandboxed, opaque │
 └──────┬───────┘   └────────────────┘   └─────────┬─────────┘
        │ prompts / answers                         │ SDK calls via postMessage
 Patty backend                                      ▼
 ┌──────▼───────┐   ┌────────────────┐   ┌───────────────────┐
 │ Agent harness│──▶│ Compiler       │   │ App gateway       │  ← single enforcement point
 │ (controller +│   │ policy, tsc,   │   │ token + manifest  │
 │  one agent)  │   │ esbuild, css   │   └──┬──────┬──────┬──┘
 └──────┬───────┘   └────────────────┘      │      │      │
        ▼                          platform data  app_records  connections proxy / AI
 ┌──────────────┐
 │ escalations  │  (Postgres table, read by the Patty team)
 └──────────────┘
```

The gateway is the single enforcement point: it checks the app's token and manifest before any data read, write or external call.

**Stack:** as built in the platform repo — Next.js (App Router) + TypeScript, Drizzle on Postgres, Tailwind + shadcn-style components, esbuild compiler. Agent: OpenAI Responses API with function calling (model per `mini-apps-tech-design.md`).

## Mini app package contract

A mini app is exactly three things, and the agent can produce nothing else. This is what makes generated code safe to run and cheap to host.

| Part | What it holds | Who writes it |
| --- | --- | --- |
| Manifest | Name, type, about, roles allowed to open it, platform resources it reads, app-owned collections and their schemas, settings, connections it needs (e.g. `google_places`) | Agent, via tools; validated by the compiler/gateway |
| `src/*.tsx` | React UI, max ~20 files, imports limited to the runtime host's allowlist (React, platform shadcn components, lucide, Recharts, Leaflet / react-leaflet, date-fns, the SDK) | Agent |
| SDK calls | The only way out of the sandbox | Fixed, provided by the platform (`platform.*`, see `mini-apps-tech-design.md` §2) |

Every SDK call is a `postMessage` to the parent frame, which forwards it to the gateway with the app's short-lived token. The manifest is the permission list: a call to a resource, connection or collection the manifest doesn't declare is rejected by the gateway.

## Agent harness

The harness is a server-side tool-use loop on the OpenAI Responses API, streamed to the builder chat over SSE. It may only declare "done" after `build` passes and a preview renders. Each builder session is one row in `build_sessions`; every message and tool call is logged to `agent_events`.

**Loop**

1. **Intake** — a cheap classifier call scores the request (see Scope control). In-scope requests continue. Unreasonable ones are rejected outright. Legitimate ones that need something missing are built as far as possible and the gap is escalated.
2. **Clarify** — the agent asks every question whose answer would change what gets built (no cap), one at a time, as tap chips where possible. It does not ask what the data or the request already answers.
3. **Plan** — the agent reads the platform schema and connection catalog, then calls `propose_plan` with a draft manifest. That renders as the plan card (what it does, data it reads, data it stores, outside services, who sees it). The builder approves or edits before code is written.
4. **Build** — the agent writes files and manifest entries through tools, never free-form.
5. **Check** — `build` runs; failures go back to the agent with the errors. Up to 5 fix attempts.
6. **Preview** — the draft reloads live beside the chat. The builder iterates in chat; each change is a new draft version.
7. **Publish** — the builder picks roles and locations and publishes (UI action, not an agent tool).

**Tools**

| Tool | Purpose |
| --- | --- |
| `get_schema` | Lists the platform resources (locations, reviews, sales_daily, menu, pnl, purchases, labor_daily) with fields and a few sample rows, scoped to the builder's tenant |
| `list_connections` | Connection catalog + which are already set up for this tenant |
| `propose_plan` | Draft manifest → plan card; blocks until the builder approves or edits |
| `read_file` / `write_file` / `delete_file` | The app's virtual file system (stored in Postgres, not on disk) |
| `define_collection` | Adds an app-owned collection with a JSON schema and row scope |
| `request_connection` | Asks the builder to connect an API key; returns status only, never the value |
| `build` | Import policy, typecheck, esbuild bundle, Tailwind CSS, render check; returns errors + console log |
| `ask_user` | Structured question to the builder (multiple choice where possible) |
| `escalate` | Hands off to the Patty team (see Scope control) |

**Guardrails**

- Per-session budgets: max agent turns, max tokens, max wall-clock time. Hitting any one triggers escalation, not a silent stop.
- Max file count and bundle size; dependency allowlist enforced by the compiler.
- The agent's context never contains secret values or other tenants' data — schema and sample rows are scoped to the builder's tenant.
- System prompt pins the package contract, the SDK types, allowed components, design rules and a generic code skeleton (`src/server/agent/prompt-skeleton.md`: file layout, an App.tsx outline with placeholders, one snippet per SDK call). It holds no example app, so each build is the agent's own work. Code that calls `fetch`, `window.parent`, `localStorage` or `eval` directly, or imports outside its own files, fails the lint/import policy in `build` (early feedback; the sandbox is the boundary).

### Agent topology: one agent, no multi-agent framework

There is exactly **one agent** — the builder agent that plans and writes the app. Everything around it is either plain code or a single, stateless LLM call with a fixed input and a JSON output. A plain-code session controller, not an LLM, decides what runs next and when to escalate.

```
 ┌───────────────── Session controller (plain code): state, budgets, hand-offs ─────────────────┐
 │                                                                                               │
 │  Intake classifier ──in scope──▶  BUILDER AGENT  ⇄  build (deterministic; errors back)        │
 │  (1 LLM call)                    (OpenAI tool loop)                                           │
 │       │                                │ tool events                                          │
 │       │ out of scope                   ▼                                                      │
 │       │                          Stuck monitor ─────▶ Escalation writer                       │
 │       └──────────────────────▶  (rules + 1 LLM call)  (1 LLM call: summary, needed)           │
 └──────────────────────────────────────────────────────────────────┬────────────────────────────┘
                                                                    ▼
                                                          escalations table (Postgres)
```

| Component | Kind | Input → output | Runs when |
| --- | --- | --- | --- |
| Session controller | Code (state machine) | Events → next state: `intake`, `clarifying`, `planning`, `building`, `checking`, `preview`, `published`, `escalated` | Always; owns budgets and the event log |
| Intake classifier | One LLM call (small, fast model) | Prompt + catalog → `{fit, needs_connections, needs_resources, reason}` | Once per new request |
| Builder agent | OpenAI tool-calling loop | Conversation + tools → file and manifest changes | Clarifying, planning and building |
| `build` | Code | Draft version → errors, console log | After each batch of edits, before every preview |
| Stuck monitor | Rules + one small LLM call | Recent events and user messages → `{stuck, signal}` | After every agent turn and user message |
| Escalation writer | One LLM call | Session events → `problem_summary`, `needed`, `severity` | When the controller escalates |

**How they coordinate:** through the session's event log in Postgres (`agent_events`), not by talking to each other. The agent emits tool calls; the controller records them, runs checks, feeds results back as tool results, and runs the stuck monitor on every turn. When the controller escalates, it stops the agent loop, runs the escalation writer, writes the row, and switches the chat to the soft or hard escalation message.

**Why not a multi-agent framework:**

- Mini apps are small (one manifest, ~20 files). One agent with the whole app in context makes fewer mistakes than several agents passing pieces between them.
- The checks that matter — typecheck, import policy, render, scope rules — are deterministic. Putting them in code makes them reliable and cheap; an LLM "reviewer agent" would be slower and less predictable.
- One loop is easy to replay and debug from `agent_events`, which is also what the Patty team reads after an escalation.
- No extra framework: the harness is the OpenAI API's function calling plus our own controller, roughly a few hundred lines.

**When we would add agents (v2):** a security reviewer before publishing apps that read sensitive data; parallel sub-agents only if apps grow well beyond the package size limits.

## Data access

Apps never write to core tables and never trigger migrations. (Mechanism as built: `platform.data.query(resource, params)` over the platform's existing scoped data layer — see `mini-apps-tech-design.md` §2–3.)

**Tier 1: Platform data (read-only)**

- Reads go through declared resources only (`locations`, `reviews`, `sales_daily`, `menu`, `pnl`, `purchases`, `labor_daily`), each a server function that applies the caller's tenant and location scope.
- The manifest lists which resources an app reads; the gateway rejects any other.
- Data not in any resource → the agent can't get it, and that is an escalation trigger (a request for Patty to add a resource).
- *Extension, not built:* agent-authored named SQL frozen into the manifest, run against read-only `app_api` views by a `SELECT`-only role with `statement_timeout`, a row cap and RLS on tenant. Use only if resources prove too narrow.

**Tier 2: App-owned data (collections)**

- One shared table `app_records` (tenant, app, collection, location, data jsonb, created_by, timestamps).
- Collections are declared in the manifest with a JSON schema; the gateway validates every write against it. Example: `bonus_rules`, `payout_history` for the GM bonus calculator.
- No per-app tables means no provisioning and no migrations. Schema changes between app versions are additive; a breaking change gets a new collection name.

**Per-user scope.** Every request derives tenant, location IDs and user ID from the token, never from app code. Resources filter by location for GMs. Each collection's visibility mirrors the platform (GMs: own location + brand-level read-only; corporate: all), and each collection carries write rules per role (`access`: insert yes/no; update and remove `none` / `own` / `all`; `restrictedFields` that only some roles may set). The gateway enforces them, so a generated app can't widen its own access, and hiding a button is never the permission.

**Tier 3: Writes to core platform data** — not allowed in v1. v2 adds a small set of allowlisted actions.

## External APIs and secrets

API keys are tenant-level **connections**, set up by the builder from a card in the chat, encrypted at rest, and injected by a server-side proxy. The key never reaches the browser, the generated code, or the LLM. (Storage, modes and proxy as built: `mini-apps-tech-design.md` §5 — managed key default, bring-your-own-key option, path allowlist, 60/min per tenant, `connection_calls` log, `MOCK_PROVIDERS=1`.)

**Setup flow in the builder**

1. The agent calls `request_connection('google_places', reason)`.
2. A "Connect Google Places" card appears in the chat: *Use platform key* (recommended) or *Add your own key*.
3. On save, the gateway runs the provider's validation request. A bad key fails here, with the error, not in front of a GM.
4. Once connected, the connection is reusable: any later app that needs it gets a one-click grant instead of a new key.

**Mock mode:** until a required connection exists, the proxy returns deterministic fixtures. The builder sees the real UI with sample data right away; the draft shows a "needs setup" banner.

## Build, deploy, runtime and access

As built — see `mini-apps-tech-design.md` §1 and §6: immutable `app_versions`, server-side compiler, prebuilt runtime host, opaque-origin sandbox with `connect-src 'none'`, HMAC app token (`sub` vs `actor`), View as (corporate, same tenant, read-only), `published_version_id` / `draft_version_id`, `app_audiences` (role × location).

## Scope control and human escalation

The harness rejects unreasonable requests at intake, and for legitimate ones it flags missing pieces and watches for stuck sessions during the build. When a legitimate request is blocked it first offers a smaller version, then hands off to the Patty team with full context. The user is never left with a silent failure.

**1. Intake scope check**

| Signal | Example | Result |
| --- | --- | --- |
| Fits the package contract | GM bonus calculator, prep checklist | Proceed |
| Needs a connection not in the catalog | "Pull our Toast POS data" | Build what's possible in mock mode + escalate for the connection |
| Needs data not in any resource | "Use our payroll history" | Escalate for a new resource |
| Needs writes to core data or server code | "Auto-place purchase orders nightly" | Offer a read-only version + escalate |
| Not a mini app | "Build a version of Linux" | Rejected outright with a plain message. Not an escalation: nothing for the Patty team to follow up. Kept only in the session log |

**2. Stuck signals during the build**

- 3 consecutive `build` failures, or the same error signature twice.
- 8+ agent turns since the last successful preview.
- Frustration from the builder: explicit ("this isn't working", "talk to a human") or implicit (the same request rephrased 3 times, detected by the classifier).
- Budget hit: turns, tokens or wall-clock limit for the session.
- Builder idle for 10+ minutes right after an error (likely gave up).

**3. Response ladder**

1. **Self-correct** — on the first failures the agent gets the errors and retries; the user sees nothing unusual.
2. **Soft** — the agent tells the user plainly what isn't working and offers a smaller version or a different approach, as a multiple-choice `ask_user`.
3. **Hard** — `escalate(reason, severity)` writes an `escalations` row. The chat shows the escalation card ("Ask our team for help" in the UX doc; "The Patty team has been looped in and will follow up"). The draft stays saved so a Patty engineer can pick it up and hand it back.

**4. Escalation log and team inbox**

Every escalation is one row in the `escalations` table. The Patty team reads them in an internal inbox at `/team` (all customers, sorted by severity, with status buttons), and an optional `ESCALATION_WEBHOOK_URL` posts each one to Slack or Teams. Each row says which tenant, which user, what they asked for, and what blocked them.

| Field | Type | What it captures |
| --- | --- | --- |
| `id`, `created_at` | uuid, timestamptz | Row identity and time |
| `tenant_id`, `tenant_name` | uuid, text | Tenant (name copied in so the table is readable without joins) |
| `user_id`, `user_email`, `user_role` | uuid, text, text | Who was building |
| `app_id`, `app_version_id`, `session_id` | uuid | The app, the draft version at the time, and the builder session (for replay from `agent_events`) |
| `trigger` | enum | `out_of_scope`, `missing_connection`, `missing_resource`, `needs_write_access`, `build_failures`, `repeated_error`, `no_preview_progress`, `user_frustration`, `budget_exceeded`, `idle_after_error`, `user_requested` |
| `severity` | enum | `low` (feature request), `medium` (user blocked, workaround offered), `high` (user blocked, no workaround) |
| `user_request` | text | The builder's original prompt |
| `problem_summary` | text | Agent-written, 2–3 sentences: what it was building and what is blocking it |
| `last_error` | text | Last build, query or proxy error, if any |
| `needed` | jsonb | What would unblock it, e.g. `{"connection": "toast_pos"}` or `{"resource": "payroll", "fields": [...]}` |
| `turns`, `tokens_used` | int | Session cost at escalation time |
| `status`, `resolution_note`, `resolved_at` | enum, text, timestamptz | `open` / `in_progress` / `resolved` / `wont_fix`, updated by hand for now |

Rows are append-only except the status fields. A few saved queries cover day-to-day use: open escalations by tenant, most common `trigger` values this week, and the most requested `needed` connections and resources. A Slack or WhatsApp alert can later be added as a database trigger on insert without changing the harness.

## Walkthroughs

### GM bonus calculator (platform data + app-owned data)

Prompt: *"Build me a simple GM bonus calculator based on 5-star ratings."*

1. **Intake:** fits the contract, proceed.
2. **Clarify:** "Flat amount per 5-star review, or tiers?" The builder picks tiers.
3. **Plan:** reads `reviews` and `locations`; stores `bonus_rules` and `payout_history`; corporate edits rules and approves, GMs see their own location.
4. **Build:**
    - UI: a month picker, a table of locations/GMs with 5-star counts and computed bonus, a tier editor for corporate, a submit/approve flow that writes to `payout_history`.
5. **Check and preview:** the preview shows real numbers from the tenant's data; View as a GM shows only their location.
6. **Publish:** audience = corporate + GMs at all locations.

No API keys, no migrations, no new tables.

### Competitor research map (external API + secrets)

Prompt: *"Build me competitor research where I can see competitors on a map and compare their menus to ours."*

1. **Intake:** fits, needs `google_places` and AI.
2. **Plan:** a map of competitors within a chosen radius of a location; clicking one shows rating, price level, review count and an AI comparison against our menu.
3. **Connections:** `request_connection('google_places')`. The Connect card appears; meanwhile the agent builds against mock responses.
4. **Build:**
    - `platform.data.query('locations')` and `('menu')` for our side.
    - `platform.fetch('google_places', …)` for nearby restaurants and place details.
    - Menu comparison: `platform.ai.complete()` with our menu and the competitor's public details, returning structured JSON (price position, overlap, gaps).
    - Map with Leaflet + OSM tiles (no browser key needed).
    - A `competitor_notes` collection so managers can save notes and pin competitors; results cached to control API and LLM cost.
5. **Key connected:** validation passes; preview switches from mocks to live data.
6. **Publish:** audience = corporate + GMs, each GM defaulting to their own location.

Competitor menus are not reliably available from Google Places; when no menu text exists, the comparison falls back to category, price level and reviews, and the UI says so.

## Data model (harness additions)

| Table | Key columns | Notes |
| --- | --- | --- |
| `build_sessions` | id, app_id, tenant_id, user_id, state, turns, tokens, started_at, updated_at | One builder conversation |
| `agent_events` | session_id, seq, type, payload jsonb, created_at | Every message and tool call; used for replay and resume |
| `escalations` | see Escalation log | Hand-offs to the Patty team |

Existing tables (`apps`, `app_versions`, `app_audiences`, `app_records`, `app_settings`, `connections`, `connection_calls`) are defined in `mini-apps-tech-design.md`.

## Tradeoffs, open questions and v2

**Options considered**

| Decision | Chosen | Rejected | Why |
| --- | --- | --- | --- |
| What the agent generates | Fixed package on the platform runtime | Full-stack app per customer (own server, own DB) | Full-stack apps need per-app provisioning, deploys and security review; the package makes every app safe by construction |
| Platform data access | Declared, scoped resources | Runtime SQL from the client; direct table access | Runtime SQL invites injection and expensive queries; direct access leaks internals |
| App-owned data | JSONB collections in one table | Tables per app; separate DB per tenant | No migrations or provisioning; good enough at mini-app scale |
| Agent topology | One agent + code controller | Multi-agent framework | Small apps, deterministic checks, easy replay |
| Secrets | Tenant-level connections, encrypted, server-side proxy | Keys shipped to the client | Client-side keys leak; proxy adds allowlists, rate limits and audit |
| Server-side code | None in v1 | V8 isolates per app | Covers both demo use cases; small attack surface |

**Open questions**

- Escalation alerting is a generic webhook today; paging and assignment are deferred.
- Review step before publish for apps that read sensitive data?
- Limits per plan: number of apps, AI and proxy usage included before metering.

**v2**

- Custom server functions and scheduled jobs (V8 isolates), e.g. nightly competitor refresh.
- Allowlisted write actions into core data.
- Named SQL over `app_api` views for apps the resources can't serve.
- Templates gallery: publish an app as a template other tenants can install.

## As built (Dec 5)

Code: `src/server/agent/` (controller, tools, prompt, session), SSE endpoint `src/app/api/apps/[id]/agent/route.ts`, builder UI `src/components/apps/builder.tsx`.

- **Controller** (`controller.ts`): plain-code state machine. Intake classifier (one structured-output call) → builder agent loop (Responses API, `previous_response_id` chaining so a plan approval can arrive in a later HTTP request) → rules-based stuck monitor → escalation writer (one structured-output call) → `escalations` row.
- **Blocking tools**: `propose_plan` and `ask_user` end the HTTP request; the pending call is saved on `build_sessions.pending` and answered by the next action (approve / revise / answer). Results of other tool calls from the same turn are saved alongside so the conversation stays valid.
- **Stuck rules** (as implemented): soft note at 3 consecutive build failures or the same error twice; escalate at 5 failures, the same error 3 times, 14 turns without a preview, an explicit "talk to a person", a second frustrated message, or the session budget (80 turns / 2.5M tokens). Long requests pause at 6 minutes with a Continue button rather than escalating.
- **Render check**: the preview iframe reports runtime errors to the builder page, which sends them back to the agent automatically (at most 2 automatic fixes per build).
- **Inputs layer** (new, per Marco): the manifest declares `inputs` (text, textarea, number, boolean, select, month, date, location). The run page shows them as the "Use" form; the server validates them (a picked location must be the user's own; its coordinates come from the platform) and passes them to the app as `platform.inputs`.
- **Keys**: only `OPENAI_API_KEY` is needed to run. Google Places is requested from the builder through the Connect card when an app needs it; drafts get sample data until then. Publishing is blocked until required connections exist.
- **Roles and write rules** (Dec 5): location roles `gm`, `agm`, `kitchen_manager`; per-collection `access` in the manifest, enforced in `store.ts`; publish dialog picks roles × locations.
- **Team inbox** (Dec 5): `/team` plus optional `ESCALATION_WEBHOOK_URL`, for legitimate requests that are blocked or stuck. Unreasonable requests are rejected at intake and never reach it.
- **Clarifying** (Dec 5, per Marco): no cap on questions before the plan.
- **Fixed AI output shapes** (Dec 5, per Marco): `aiOutputs` in the manifest, enforced with OpenAI structured outputs and validated by the gateway; one optional focus input and one free-text field are the only flexible parts.
- **Opening behavior** (Dec 5, per Marco): `open: direct | form` per app; direct apps start on the user's own restaurant and current period with inputs as filters.
- **Not built yet**: idle-after-error detection (needs a background job), the "same request rephrased 3 times" classifier, version rollback UI. `define_collection` is folded into the manifest (`propose_plan` / `update_manifest`). `CLAUDE.md` and `mini-apps-ux-design.md` referenced above are not in this repo.
