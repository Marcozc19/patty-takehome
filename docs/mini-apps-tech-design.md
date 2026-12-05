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
  - The reference app compiles in about 1.8 s to about 10 KB of JS.
- **Runtime host** (`public/runtime/host.js`), built once: React, the platform's shadcn components (29), lucide, Recharts, Leaflet / react-leaflet, date-fns, the SDK. Apps can't install npm packages, which removes supply-chain risk.
- **Sandbox:** `sandbox="allow-scripts allow-forms"` without allow-same-origin, so the app runs on an opaque origin. CSP: `default-src 'none'`, nonce scripts plus the host only, `connect-src 'none'`, images limited to the runtime and map tiles.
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
- `platform.ai.complete({ prompt })`.

## 3. App data: one shared table
- `app_records(tenant_id, app_id, collection, location_id, data jsonb, created_by, …)`.
- Collections are declared in the manifest with a JSON schema, validated on every write (ajv).
- Quotas: 10k records per collection, 20 KB per record.
- **Visibility** mirrors the platform: GMs see their own location plus brand-level records (they can't edit brand-level); corporate sees everything.
- **Why one table:**
  - The LLM never runs DDL against production.
  - It scales with the number of apps.
  - One enforcement point.
  - Precedent: generic metadata-driven storage in Salesforce-style multitenant systems, document stores.
- **Upgrade path:** schemas are declared, so a heavy app can be promoted to real tables (a dedicated schema or Neon branch) by generated code, with no change to the app. Triggers: about 1M rows, real relational needs, or an enterprise isolation requirement.
- **Production:** RLS on `app_records`, and partitioning by tenant hash.

## 4. Settings and the input → output contract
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
- **View as:** corporate only, same tenant only, **read-only** (writes rejected when `sub ≠ actor` in preview).
- `apps.published_version_id` / `draft_version_id`. Users run the published version; edits create drafts.
- `app_audiences` (role × location) controls the sidebar and access to the run page.

## 7. Agent harness (next)
- OpenAI Responses API with function calling (`gpt-6.2-sol` by default, `OPENAI_AGENT_MODEL`), streamed to the chat over SSE. Quick calls (intake, escalation notes, `platform.ai`) use `gpt-6-luna` (`OPENAI_FAST_MODEL`).
- Loop: scope check → clarify (at most 2) → `propose_plan` (manifest, which becomes the plan card) → approval → build tools (`get_schema`, `write_file`, `read_file`, `build`, `request_connection`, `escalate`) → up to 5 fix attempts → escalate.
- Context: SDK types, resource schemas, allowed components, design rules, the reference app (`src/miniapps/gm-bonus`).
- Guardrails: token budgets; out-of-scope requests stopped at the scope check; `escalations` table plus a notification.

## Verified (Dec 5)
- **Sandbox probe as a GM:** 10 of 10 escape attempts blocked: direct fetch, image exfiltration, cookies, localStorage, parent DOM, unapproved resource, another location's data, undeclared collection, schema-breaking write. Reviews were scoped to the GM's own location.
- **Round trip:** GM submits a payout in the app → corporate approves → GM sees "Approved by Priya Shah".
