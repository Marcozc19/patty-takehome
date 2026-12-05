# Mini apps: technical design (approved Dec 5)

**Core idea:** a mini app is untrusted code. It runs in a locked-down iframe with no network access. Its only way out is one gateway, and that gateway reuses the platform's existing permissions.

```
Builder / user page ── <iframe sandbox="allow-scripts"> (opaque origin, CSP connect-src 'none')
        │ postMessage (only from this iframe)
        ▼
Parent relay (AppFrame) ── POST /api/apps/rpc + short-lived app token
        ▼
App Gateway: verify token → ctxForUser(sub) → check manifest scopes → execute
   ├─ platform data (read-only resources over the existing scoped data layer)
   ├─ app_records (shared JSONB table, schema-validated)
   ├─ connections proxy (vault, path allowlist, rate limit, audit log)
   └─ platform.ai (text only, no tools)
```

## 1. Code: storage and runtime
- **Generated React + TypeScript files**, stored per **immutable** `app_versions` row: `files`, `manifest`, `bundle_js`, `bundle_css`.
- **Compiler** (`src/server/apps/compiler.ts`):
  1. Import policy: allowlisted packages or relative files only.
  2. Typecheck against the real SDK and shadcn types.
  3. esbuild IIFE bundle, with allowlisted imports mapped to the host's module registry.
  4. Tailwind CSS generated for exactly the classes used, with the shared theme.
  - A small app compiles in about 1.8 s to about 10 KB of JS.
- **Runtime host** (`public/runtime/host.js`), built once: React, the platform's shadcn components (29), lucide, Recharts, Leaflet / react-leaflet, date-fns, the SDK. Apps can't install npm packages, which removes supply-chain risk.
- **Sandbox:** `sandbox="allow-scripts allow-forms"` without allow-same-origin, so the app runs on an opaque origin. CSP: `default-src 'none'`, nonce scripts plus the host only, `connect-src 'none'`, images limited to the runtime and map tiles.
- **Frame navigation:** a sandboxed frame can still navigate itself, which would let app code send data out in a URL. Platform pages send `Content-Security-Policy: frame-src 'self'`, so the app frame can only load this origin.
- **Compiler guards:** relative imports must stay inside the app's own files (no reaching into platform source or the server's disk), and a lint pass rejects `fetch`, `window.parent`, browser storage, `eval` and page navigation with a readable error for the agent. The lint is early feedback; the sandbox, CSP and gateway are the boundary.
- **Rejected alternatives:**
  - JSON/DSL: too limited.
  - Deploy per app: heavy. This is the path for heavy apps later.
  - Bundling in the browser: the agent can't see compile errors.

## 2. SDK (`@platform/sdk`, types in `src/runtime/sdk-types.d.ts`)
- `platform.context`: user, locations, tenant, dataThrough, app.
- `platform.data.query(resource, params)` and `useData`: locations, reviews, sales_daily, menu, pnl, purchases, labor_daily. Read-only and scoped to the user. Money in dollars.
- `platform.store(collection)` and `useCollection`: list / insert / update / remove.
- `platform.settings` / `settingsFor(locationId)`.
- `platform.fetch(connection, req)`.
- `platform.ai.complete({ prompt, output? })`: text only, no tools. Rate limited per tenant (30/min) and logged to `connection_calls` like outside services.
  - **Structured answers have a fixed shape per app.** The builder agent declares each shape at build time in the manifest (`aiOutputs: [{ name, description, schema }]`), the builder sees the sections on the plan card, and it is saved with the app version. At run time the app only names the shape (`output: "comparison"`); the gateway sends it to OpenAI as a strict structured-output schema and validates the reply before returning it. An app cannot send a schema at run time, so every user gets the same sections every time.
  - **Two flexible slots, by convention:** an optional "What should I focus on?" input that steers the content, and one free-text `anythingElse` field at the end of the shape for what doesn't fit.

## 3. App data: one shared table
- `app_records(tenant_id, app_id, collection, location_id, data jsonb, created_by, …)`.
- Collections are declared in the manifest with a JSON schema, validated on every write (ajv).
- Quotas: 10k records per collection, 20 KB per record.
- **Visibility** mirrors the platform: location staff (GM, assistant GM, kitchen manager) see their own location plus brand-level records (they can't edit brand-level); corporate sees everything.
- **Write rules per role** are part of the manifest (`collections[].access`) and enforced in the gateway (`src/server/apps/store.ts`), not in app code:
  - per role: `insert` yes/no, `update` and `remove` = `none` | `own` (records the user created) | `all`. Defaults: corporate all; GM adds and changes only their own; assistant GM and kitchen manager follow the GM rule unless given their own.
  - `restrictedFields`: fields only listed roles may set or change, with a forced starting value for everyone else. GM bonus: a GM can submit a payout but it always starts `pending`, and only corporate can set `status` / `approvedBy` or edit a payout.
  - The plan card shows these rules in plain words; loosening them later needs the builder's approval again.
- **Why one table:**
  - The LLM never runs DDL against production.
  - It scales with the number of apps.
  - One enforcement point.
  - Precedent: generic metadata-driven storage in Salesforce-style multitenant systems, document stores.
- **Upgrade path:** schemas are declared, so a heavy app can be promoted to real tables (a dedicated schema or Neon branch) by generated code, with no change to the app. Triggers: about 1M rows, real relational needs, or an enterprise isolation requirement.
- **Production:** RLS on `app_records`, and partitioning by tenant hash.

## 4. Settings and the input → output contract
- **How an app opens** (`open` in the manifest, chosen by the agent, shown on the plan card): `direct` goes straight to results with the defaults (own restaurant, current period) and shows the inputs as a filter bar; `form` asks first, prefilled. Trackers, explorers and reports with sensible defaults open directly; only tools that need something from the user ask first. Location staff never type coordinates or pick a location; corporate gets a location picker and, where the app allows it, coordinates.
- **Three layers:** code (builder, through chat); **settings** (builder, through an auto-generated form, with optional per-location overrides); **inputs** (user, each time).
- The manifest has:
  - `type`: report | calculator | tracker | explorer, each with a standard layout
  - `about`: uses / youChoose / youGet
  - `roles`: what corporate and GMs each see
  - `settings`
- The run page renders an **About** card from the manifest: uses / you choose / you get / rules / data sources / data freshness. The builder's plan card comes from the same manifest.
- `app_settings`: brand row (`location_id` null) plus per-location rows, for settings marked `perLocation` only.

## 5. Secrets and external APIs
- `connections` table: provider, mode (`managed` | `byok`), AES-256-GCM ciphertext (production: KMS envelope encryption), last 4 characters only for display.
- Provider registry (e.g. `google_places`): base URL, **path allowlist**, how the key is attached.
- The proxy checks the manifest (in the gateway), the path and the rate limit (60/min per tenant), adds the key, and logs to `connection_calls`. The key never reaches the browser, the app, the chat or the model.
- **Managed** (platform key, metered per tenant) is the default; bring-your-own-key is for long-tail APIs. `MOCK_PROVIDERS=1` enables deterministic mock responses for offline demos.

## 6. Auth, publishing, View as
- **App token:** HMAC-signed with `appId, versionId, tenantId, sub, actor, preview, exp`. `sub` is the user whose permissions apply; `actor` is the real viewer (audit).
- **Token is bound to the session:** `/api/apps/rpc` only accepts a token from the signed-in user it was minted for (`actor`). The token is visible to the app's own code, so on its own it must be worthless.
- **Roles:** `corporate` (all locations) and three location roles: `gm`, `agm`, `kitchen_manager` (one location each). Demo sign-in is the "Viewing as" switcher (an unsigned cookie); production uses real auth.
- **View as:** corporate only, same tenant only, **read-only** (writes rejected when `sub ≠ actor` in preview).
- `apps.published_version_id` / `draft_version_id`. Users run the published version; edits create drafts.
- `app_audiences` (role × location) controls the sidebar and access to the run page. The publish dialog picks corporate and/or any of the three location roles, at all or some locations.

## 7. Agent harness (next)
- OpenAI Responses API with function calling (`gpt-6.2-sol` by default, `OPENAI_AGENT_MODEL`), streamed to the chat over SSE. Quick calls (intake, escalation notes, `platform.ai`) use `gpt-6-luna` (`OPENAI_FAST_MODEL`).
- Loop: scope check (unreasonable requests are rejected here) → clarify (as many questions as needed) → `propose_plan` (manifest, which becomes the plan card) → approval → build tools (`get_schema`, `write_file`, `read_file`, `build`, `request_connection`, `escalate`) → up to 5 fix attempts → escalate.
- Context: SDK types, resource schemas, allowed components, design rules, and a generic code skeleton (`src/server/agent/prompt-skeleton.md`: file layout, an App.tsx outline with placeholders, one snippet per SDK call). No example app is given to the agent and none is seeded; every app is built through the builder.
- Guardrails: token budgets; unreasonable requests rejected at the scope check; `escalations` table, team inbox and webhook for legitimate requests that are blocked.

## Escalation (as built)
- Every hand-off is a row in `escalations` and shows up in the **Patty team inbox** at `/team` (internal page, all customers, sorted by severity, with the request, what blocked it, what would unblock it, session cost, and status buttons). `ESCALATION_WEBHOOK_URL` also posts each one to Slack/Teams.
- Unreasonable requests ("build Linux") are not escalations: intake rejects them with a clear message and nothing goes to the team. The inbox is for legitimate requests that need a missing service or data, need write access, or got stuck.
- Frustration hand-off needs two clearly frustrated messages with no working build in between; ordinary bug reports go to the agent.

## Verified (Dec 5)
- **Role rules, with a GM's token:** inserting an "approved" payout is stored as `pending`; editing or deleting an approved payout is rejected; the same token without the GM's session, or from another user, is rejected.
- **Frame navigation:** a sandboxed frame trying to load another origin is blocked by `frame-src`.
- **Compiler:** importing `../../src/...` and calling `fetch` / `window.parent` / `localStorage` both fail the build.
- **Sandbox probe as a GM:** 10 of 10 escape attempts blocked: direct fetch, image exfiltration, cookies, localStorage, parent DOM, unapproved resource, another location's data, undeclared collection, schema-breaking write. Reviews were scoped to the GM's own location.
- **Round trip:** GM submits a payout in the app → corporate approves → GM sees "Approved by Priya Shah".
