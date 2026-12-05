# Restaurant platform (base for the mini-apps builder)

A multi-tenant restaurant operations platform with realistic seeded data. Two personas:

- **Corporate** (e.g. Priya Shah, VP of Operations, Taco Fiesta) sees every location of their brand, compares locations, and drills in.
- **GM** (e.g. Mei Chen, General Manager, Downtown SJ) sees only their own location and acts on it (receives deliveries, replies to reviews). Each location also has an **assistant GM** and a **kitchen manager**: same location scope, separate roles for who gets an app and what they may change in it.

Mini apps live under **Apps** in the sidebar: corporate builds them by chatting with an agent (Build an app), approves a plan, connects outside services when needed, previews (including "View as" a GM) and publishes to roles × locations. Everyone uses them from the Apps list: press **Use**, fill in the inputs the app declared, and it opens. See `docs/mini-apps-tech-design.md` and `docs/agent-harness-design.md`. To test with the real model, hand `docs/local-test-plan.md` to Claude Code.

Unreasonable requests ("build Linux") are simply rejected. When a legitimate request can't be delivered (missing data or service, needs write access, stuck), the builder hands off to the Patty team: see the internal inbox at `/team` (link at the bottom of the sidebar).

Testing the builder without spending tokens: `npx tsx scripts/mock-openai.ts` and set `OPENAI_BASE_URL=http://localhost:4010/v1` (a fake model that plays the builder agent from fixtures in `scripts/mock-model/`; the real agent never sees them).

No mini app is pre-installed. After `npm run db:reset` the Apps list is empty and every app is created through the builder. The agent's prompt holds the tech stack, the SDK types, the manifest format and a generic code skeleton (`src/server/agent/prompt-skeleton.md`), not example apps.

## Run it

```bash
npm install
# Postgres 16 (local or Supabase). Put the URL in .env:
echo "DATABASE_URL=postgres://postgres@localhost:5433/platform" > .env
cp .env.example .env    # then set DATABASE_URL and OPENAI_API_KEY (the only key you need)
npm run db:reset        # create tables + seed (~25s)
npm run build:runtime   # mini-app runtime host (npm run build does this automatically)
npm run dev             # or: npm run build && npm start   → http://localhost:3000
npm run test:isolation  # proves writes can't cross locations/tenants
npm run test:roles      # proves role rules inside a mini app are enforced by the gateway (GM can't approve their own bonus)
```

Use the **Viewing as (demo)** dropdown at the bottom of the sidebar to switch users. It stands in for real auth.

## Stack

Next.js 15 (App Router, Server Components, Server Actions), TypeScript, Drizzle (schema + migrations), postgres.js, Tailwind 4, and **shadcn/ui** (new-york style, Radix primitives, shadcn Chart on Recharts).

### UI system
- `src/components/ui/*`: stock shadcn components (button, card, badge, table, select, textarea, tabs, separator, tooltip, chart). `components.json` is configured, so `npx shadcn add <component>` works wherever the shadcn registry is reachable.
- `src/app/globals.css`: the shadcn theme. Cool steel neutrals plus `--brand`, which is set per tenant in the platform layout and is the only saturated color.
- `src/components/platform.tsx`: platform building blocks composed from shadcn (`Section`, `PageHeader`, `Flag`, `Delta`, `Stars`, `FilterLink`).
- `src/components/pnl-ticket.tsx`: the one custom visual, the P&L ticket.

Mini apps will be generated against this same component set and theme, so they look native.

## Data model

| Area | Tables |
|---|---|
| Tenancy | `tenants`, `locations` (real Bay Area addresses + lat/lng, `google_place_id` for later Places matching), `users` (`role: corporate \| gm`, `location_id`) |
| Menu | `menu_items`, `ingredients`, `recipes`, `recipe_ingredients` (brand-level) |
| Purchasing | `suppliers`, `purchase_orders`, `purchase_order_lines` |
| Point of sale | `orders`, `order_items`, `daily_location_sales` (nightly-style rollup incl. recipe-based theoretical food cost) |
| Labor | `employees`, `shifts` |
| Overheads | `operating_expenses` (monthly rent, utilities, management, …) |
| Reviews | `reviews` (with `reply`, `replied_by`) |

Every table carries `tenant_id`, so every scoping check is a one-line filter.

**P&L definition** (dashboard ticket): Revenue (POS net sales) − Food & packaging (purchases expected in the period) − Labor (shifts) − Delivery fees (25% of DoorDash + Uber Eats sales) − Operating (monthly overheads, prorated by day) = **Net**. Periods are full Mon–Sun weeks, because weekly purchase orders only reconcile with sales over whole weeks.

**Seed story:** 26 weeks of data, ~265k orders. Downtown SJ declines over the last ~8 weeks. Its rating falls (4.2 → 3.4), sales slip 10%, labor stays scheduled for the old volume (labor % rises to ~35%), waste rises (food-cost gap +2.4 pts), and reply rate drops. The corporate dashboard's "Needs attention" list surfaces all of it.

## Access control (the part the builder will reuse)

```
cookie uid → getCtx() → { tenantId, role, locationIds }      src/server/context.ts
                              │
             every read/write goes through src/server/data/*.ts
             WHERE tenant_id = ctx.tenantId AND location_id IN ctx.locationIds
```

- Pages never query the database directly.
- An out-of-scope `?location=` or record ID returns 404, not 403, so it doesn't reveal that the record exists.
- Writes are narrow named actions (`markReceived`, `replyToReview`) and are scoped the same way.
- **For mini apps:** the SDK gateway builds the same `ctx` from the app's scoped token and calls these same functions. An app can only ever see what its user can see.
- **Production hardening:** Postgres row-level security as a second layer, and real auth (Supabase Auth or Clerk).

## Pages

| Page | Corporate | GM |
|---|---|---|
| Dashboard | Brand P&L ticket, location comparison against targets, "Needs attention", weekly revenue and costs, net margin by location | Store P&L ticket, deliveries to receive, reviews waiting, against-target checklist, weekly chart, channel and daypart mix |
| Menu & recipes | Plate cost, food cost %, margin, units sold, menu-engineering class; recipe costing | Same menu with own-store sales; recipe and prep notes, no costs |
| Purchases | Spend by supplier, actual vs. recipe food cost by location, all POs with filters | Spend, deliveries to receive (**Mark received** saves to the database), own POs |
| Locations, reviews & ratings | Aggregates, per-location table (ratings next to revenue, margin, labor), rating trend, review feed filterable by location | Own ratings, trend, feed with **Reply** (saves to the database) |
