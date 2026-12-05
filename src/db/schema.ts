import {
  pgTable, serial, integer, text, timestamp, date, doublePrecision, boolean, jsonb, pgEnum, index, numeric,
} from "drizzle-orm/pg-core";

export const roleEnum = pgEnum("role", ["corporate", "gm", "agm", "kitchen_manager"]);
export const poStatusEnum = pgEnum("po_status", ["draft", "ordered", "received"]);
export const reviewSourceEnum = pgEnum("review_source", ["google", "yelp", "internal"]);
export const channelEnum = pgEnum("channel", ["dine_in", "takeout", "doordash", "ubereats"]);
export const daypartEnum = pgEnum("daypart", ["breakfast", "lunch", "afternoon", "dinner", "late"]);
export const orderStatusEnum = pgEnum("order_status", ["closed", "voided", "refunded"]);
export const paymentEnum = pgEnum("payment_method", ["card", "cash", "third_party"]);

// ── Tenancy ───────────────────────────────────────────────────────────────
export const tenants = pgTable("tenants", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  cuisine: text("cuisine").notNull(),
  accentColor: text("accent_color").notNull(),
});

export const locations = pgTable("locations", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  name: text("name").notNull(),
  address: text("address").notNull(),
  city: text("city").notNull(),
  lat: doublePrecision("lat").notNull(),
  lng: doublePrecision("lng").notNull(),
  googlePlaceId: text("google_place_id"), // filled later via Places API match
  openedAt: date("opened_at").notNull(),
}, (t) => [index("locations_tenant_idx").on(t.tenantId)]);

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  title: text("title").notNull(),
  role: roleEnum("role").notNull(),
  locationId: integer("location_id").references(() => locations.id), // null for corporate
});

// ── Menu & recipes (brand-level) ──────────────────────────────────────────
export const menuItems = pgTable("menu_items", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  name: text("name").notNull(),
  category: text("category").notNull(),
  description: text("description").notNull(),
  priceCents: integer("price_cents").notNull(),
  isActive: boolean("is_active").notNull().default(true),
}, (t) => [index("menu_items_tenant_idx").on(t.tenantId)]);

export const ingredients = pgTable("ingredients", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  name: text("name").notNull(),
  unit: text("unit").notNull(),
  costPerUnitCents: numeric("cost_per_unit_cents", { precision: 10, scale: 2, mode: "number" }).notNull(),
  supplierCategory: text("supplier_category").notNull(),
});

export const recipes = pgTable("recipes", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  menuItemId: integer("menu_item_id").notNull().references(() => menuItems.id).unique(),
  yieldPortions: integer("yield_portions").notNull().default(1),
  prepNotes: text("prep_notes").notNull(),
});

export const recipeIngredients = pgTable("recipe_ingredients", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  recipeId: integer("recipe_id").notNull().references(() => recipes.id),
  ingredientId: integer("ingredient_id").notNull().references(() => ingredients.id),
  quantity: doublePrecision("quantity").notNull(),
});

// ── Purchasing ────────────────────────────────────────────────────────────
export const suppliers = pgTable("suppliers", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  name: text("name").notNull(),
  category: text("category").notNull(),
});

export const purchaseOrders = pgTable("purchase_orders", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  supplierId: integer("supplier_id").notNull().references(() => suppliers.id),
  orderedAt: timestamp("ordered_at", { withTimezone: true }).notNull(),
  expectedAt: timestamp("expected_at", { withTimezone: true }).notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }),
  status: poStatusEnum("status").notNull(),
  totalCents: integer("total_cents").notNull(),
}, (t) => [index("po_scope_idx").on(t.tenantId, t.locationId, t.orderedAt)]);

export const purchaseOrderLines = pgTable("purchase_order_lines", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  purchaseOrderId: integer("purchase_order_id").notNull().references(() => purchaseOrders.id),
  ingredientId: integer("ingredient_id").notNull().references(() => ingredients.id),
  quantity: doublePrecision("quantity").notNull(),
  unitCostCents: numeric("unit_cost_cents", { precision: 10, scale: 2, mode: "number" }).notNull(),
}, (t) => [index("pol_po_idx").on(t.purchaseOrderId)]);

// ── Reviews ───────────────────────────────────────────────────────────────
export const reviews = pgTable("reviews", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  source: reviewSourceEnum("source").notNull(),
  rating: integer("rating").notNull(),
  author: text("author").notNull(),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  reply: text("reply"),
  repliedAt: timestamp("replied_at", { withTimezone: true }),
  repliedBy: integer("replied_by").references(() => users.id),
}, (t) => [index("reviews_scope_idx").on(t.tenantId, t.locationId, t.createdAt)]);

// ── Point of sale ─────────────────────────────────────────────────────────
export const orders = pgTable("orders", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
  closedAt: timestamp("closed_at", { withTimezone: true }).notNull(),
  channel: channelEnum("channel").notNull(),
  daypart: daypartEnum("daypart").notNull(),
  guestCount: integer("guest_count").notNull(),
  subtotalCents: integer("subtotal_cents").notNull(),
  discountCents: integer("discount_cents").notNull().default(0),
  taxCents: integer("tax_cents").notNull(),
  tipCents: integer("tip_cents").notNull().default(0),
  totalCents: integer("total_cents").notNull(),
  paymentMethod: paymentEnum("payment_method").notNull(),
  status: orderStatusEnum("status").notNull(),
}, (t) => [index("orders_scope_idx").on(t.tenantId, t.locationId, t.openedAt)]);

export const orderItems = pgTable("order_items", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  orderId: integer("order_id").notNull().references(() => orders.id),
  menuItemId: integer("menu_item_id").notNull().references(() => menuItems.id),
  quantity: integer("quantity").notNull(),
  unitPriceCents: integer("unit_price_cents").notNull(),
  isComp: boolean("is_comp").notNull().default(false),
  isVoid: boolean("is_void").notNull().default(false),
}, (t) => [index("order_items_order_idx").on(t.orderId), index("order_items_scope_idx").on(t.tenantId, t.locationId)]);

/** Daily rollup per location, rebuilt by the seed (in prod: nightly job / incremental). */
export const dailyLocationSales = pgTable("daily_location_sales", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  date: date("date").notNull(),
  netSalesCents: integer("net_sales_cents").notNull(),
  orders: integer("orders").notNull(),
  guests: integer("guests").notNull(),
  byChannel: jsonb("by_channel").$type<Record<string, number>>().notNull(),
  byDaypart: jsonb("by_daypart").$type<Record<string, number>>().notNull(),
  theoreticalFoodCostCents: integer("theoretical_food_cost_cents").notNull(),
}, (t) => [index("dls_scope_idx").on(t.tenantId, t.locationId, t.date)]);

// ── Labor ─────────────────────────────────────────────────────────────────
export const employees = pgTable("employees", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  name: text("name").notNull(),
  role: text("role").notNull(),
  hourlyRateCents: integer("hourly_rate_cents").notNull(),
});

export const shifts = pgTable("shifts", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  employeeId: integer("employee_id").notNull().references(() => employees.id),
  clockIn: timestamp("clock_in", { withTimezone: true }).notNull(),
  clockOut: timestamp("clock_out", { withTimezone: true }).notNull(),
  laborCostCents: integer("labor_cost_cents").notNull(),
}, (t) => [index("shifts_scope_idx").on(t.tenantId, t.locationId, t.clockIn)]);

// ── Operating expenses (rent, utilities, …) → enables true Net ────────────
export const operatingExpenses = pgTable("operating_expenses", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  locationId: integer("location_id").notNull().references(() => locations.id),
  month: date("month").notNull(), // first day of month
  category: text("category").notNull(), // rent | utilities | marketing | repairs | software | insurance
  amountCents: integer("amount_cents").notNull(),
}, (t) => [index("opex_scope_idx").on(t.tenantId, t.locationId, t.month)]);

// ══ Mini apps ═════════════════════════════════════════════════════════════
export const appStatusEnum = pgEnum("app_status", ["draft", "published", "archived"]);
export const versionStatusEnum = pgEnum("version_status", ["building", "ready", "failed"]);
export const connectionModeEnum = pgEnum("connection_mode", ["managed", "byok"]);
export const feedbackKindEnum = pgEnum("feedback_kind", ["problem", "idea", "praise"]);
export const feedbackStatusEnum = pgEnum("feedback_status", ["new", "planned", "fixed", "closed"]);

export const apps = pgTable("apps", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  summary: text("summary").notNull().default(""),
  icon: text("icon").notNull().default("Boxes"), // lucide icon name
  status: appStatusEnum("status").notNull().default("draft"),
  createdBy: integer("created_by").notNull().references(() => users.id),
  publishedVersionId: integer("published_version_id"),
  draftVersionId: integer("draft_version_id"),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("apps_tenant_idx").on(t.tenantId)]);

/** Immutable snapshot of an app's source, manifest and compiled output. */
export const appVersions = pgTable("app_versions", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  appId: integer("app_id").notNull().references(() => apps.id),
  number: integer("number").notNull(),
  files: jsonb("files").$type<Record<string, string>>().notNull(),
  manifest: jsonb("manifest").notNull(),
  bundleJs: text("bundle_js"),
  bundleCss: text("bundle_css"),
  status: versionStatusEnum("status").notNull().default("building"),
  buildErrors: jsonb("build_errors").$type<string[]>(),
  notes: text("notes"),
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("app_versions_app_idx").on(t.appId)]);

/** Who sees a published app: role and optional location (null = all locations). */
export const appAudiences = pgTable("app_audiences", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  appId: integer("app_id").notNull().references(() => apps.id),
  role: roleEnum("role").notNull(),
  locationId: integer("location_id").references(() => locations.id),
});

/**
 * App-owned data lives in `app_records`: one shared document table, partitioned by tenant (hash of tenant_id).
 * drizzle-kit can't describe a partitioned table, so it is not defined here: `scripts/migrate-app-records.ts` creates
 * it (and converts an older, unpartitioned one), and `drizzle.config.ts` tells drizzle-kit to leave `app_records*` alone.
 *   app_records(id, tenant_id, app_id, collection, location_id, data jsonb, created_by, created_at, updated_at)
 *   primary key (tenant_id, id) · index (tenant_id, app_id, collection, location_id)
 */

/**
 * Run history: one row each time someone opens an app (the sandboxed document is served). The gateway adds to
 * `calls` / `errors` as the app works, so a run shows who used which version, with what inputs, and how it went.
 */
export const appRuns = pgTable("app_runs", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  appId: integer("app_id").notNull().references(() => apps.id),
  versionId: integer("version_id").notNull().references(() => appVersions.id),
  /** Whose permissions the run used (for "View as", the person being viewed as). */
  userId: integer("user_id").notNull().references(() => users.id),
  /** Who was actually at the screen. */
  actorId: integer("actor_id").notNull().references(() => users.id),
  locationId: integer("location_id").references(() => locations.id), // the user's own restaurant; null for corporate
  preview: boolean("preview").notNull().default(false), // a draft opened from the builder, not a published app
  inputs: jsonb("inputs").$type<Record<string, unknown>>().notNull(),
  /** Hash of the app token the run was opened with: how the gateway finds the run a call belongs to. */
  tokenHash: text("token_hash").notNull(),
  calls: integer("calls").notNull().default(0),
  errors: integer("errors").notNull().default(0),
  lastError: text("last_error"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  lastCallAt: timestamp("last_call_at", { withTimezone: true }),
}, (t) => [index("app_runs_app_idx").on(t.tenantId, t.appId, t.startedAt), index("app_runs_token_idx").on(t.tokenHash)]);

/** Builder-editable settings: brand defaults (location null) + per-location overrides. */
export const appSettings = pgTable("app_settings", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  appId: integer("app_id").notNull().references(() => apps.id),
  locationId: integer("location_id").references(() => locations.id),
  values: jsonb("values").$type<Record<string, unknown>>().notNull(),
  updatedBy: integer("updated_by").notNull().references(() => users.id),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Legacy builder transcript table from the first prototype. Unused: the harness logs to build_sessions + agent_events. */
export const appMessages = pgTable("app_messages", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  appId: integer("app_id").notNull().references(() => apps.id),
  role: text("role").notNull(), // user | assistant
  content: jsonb("content").notNull(), // content blocks
  ui: jsonb("ui"), // rendered UI events (plan card, steps, connect card…)
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("app_messages_app_idx").on(t.appId, t.id)]);

/** External service credentials. Secret is AES-256-GCM encrypted; never leaves the server. */
export const connections = pgTable("connections", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  provider: text("provider").notNull(),
  mode: connectionModeEnum("mode").notNull(),
  secretCiphertext: text("secret_ciphertext"),
  secretLast4: text("secret_last4"),
  createdBy: integer("created_by").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** What the web_menus connection last read for a restaurant (kept 7 days), so apps don't re-read a website on every open. */
export const webMenuCache = pgTable("web_menu_cache", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  placeId: text("place_id").notNull(),
  result: jsonb("result").notNull(),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("web_menu_cache_place_idx").on(t.tenantId, t.placeId)]);

export const connectionCalls = pgTable("connection_calls", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  appId: integer("app_id").notNull().references(() => apps.id),
  userId: integer("user_id").notNull().references(() => users.id),
  provider: text("provider").notNull(),
  path: text("path").notNull(),
  status: integer("status").notNull(),
  durationMs: integer("duration_ms").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const appFeedback = pgTable("app_feedback", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  appId: integer("app_id").notNull().references(() => apps.id),
  versionId: integer("version_id").notNull().references(() => appVersions.id),
  userId: integer("user_id").notNull().references(() => users.id),
  locationId: integer("location_id").references(() => locations.id),
  kind: feedbackKindEnum("kind").notNull(),
  body: text("body").notNull(),
  context: jsonb("context"),
  status: feedbackStatusEnum("status").notNull().default("new"),
  fixedInVersion: integer("fixed_in_version"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const appFeedbackReplies = pgTable("app_feedback_replies", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  feedbackId: integer("feedback_id").notNull().references(() => appFeedback.id),
  userId: integer("user_id").notNull().references(() => users.id),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const appRequests = pgTable("app_requests", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  userId: integer("user_id").notNull().references(() => users.id),
  locationId: integer("location_id").references(() => locations.id),
  title: text("title").notNull(),
  body: text("body").notNull(),
  status: text("status").notNull().default("open"), // open | building | done | declined
  appId: integer("app_id").references(() => apps.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Hand-offs to the Patty team (v1: database only). See docs/agent-harness-design.md "Escalation log". */
export const escalations = pgTable("escalations", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  tenantName: text("tenant_name").notNull(),
  userId: integer("user_id").notNull().references(() => users.id),
  userEmail: text("user_email").notNull(),
  userRole: text("user_role").notNull(),
  appId: integer("app_id").references(() => apps.id),
  appVersionId: integer("app_version_id"),
  sessionId: integer("session_id"),
  // out_of_scope | missing_connection | missing_resource | needs_write_access | build_failures | repeated_error |
  // no_preview_progress | user_frustration | budget_exceeded | idle_after_error | user_requested
  trigger: text("trigger").notNull(),
  severity: text("severity").notNull().default("medium"), // low | medium | high
  userRequest: text("user_request").notNull().default(""),
  problemSummary: text("problem_summary").notNull(),
  lastError: text("last_error"),
  needed: jsonb("needed"),
  turns: integer("turns").notNull().default(0),
  tokensUsed: integer("tokens_used").notNull().default(0),
  // draft (ticket card shown, builder hasn't sent it) | dismissed (builder chose not to send) | open | in_progress | resolved | wont_fix
  status: text("status").notNull().default("open"),
  resolutionNote: text("resolution_note"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("escalations_tenant_idx").on(t.tenantId, t.status)]);

/** One builder conversation for an app. Holds the working copy (files + manifest) between builds. */
export const buildSessions = pgTable("build_sessions", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  appId: integer("app_id").notNull().references(() => apps.id),
  userId: integer("user_id").notNull().references(() => users.id),
  // intake | clarifying | planning | awaiting_approval | building | preview | published | escalated
  state: text("state").notNull().default("intake"),
  userRequest: text("user_request").notNull().default(""),
  files: jsonb("files").$type<Record<string, string>>().notNull().default({}),
  manifest: jsonb("manifest"),
  approvedManifest: jsonb("approved_manifest"),
  /** Tool calls waiting on the builder (plan approval, question) + results already computed for the same turn. */
  pending: jsonb("pending"),
  turns: integer("turns").notNull().default(0),
  tokens: integer("tokens").notNull().default(0),
  buildFailStreak: integer("build_fail_streak").notNull().default(0),
  lastErrorSig: text("last_error_sig"),
  turnsSincePreview: integer("turns_since_preview").notNull().default(0),
  /** Run lock: one request works on a session at a time, across server instances. Expires on its own if the function is killed. */
  lockedUntil: timestamp("locked_until", { withTimezone: true }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("build_sessions_app_idx").on(t.appId)]);

/** Append-only log of every message, tool call and UI card in a session (replay, resume, escalation context). */
export const agentEvents = pgTable("agent_events", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => buildSessions.id),
  seq: integer("seq").notNull(),
  type: text("type").notNull(),
  payload: jsonb("payload").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("agent_events_session_idx").on(t.sessionId, t.seq)]);

/** "New app" cards / feedback notifications per user. */
export const appNotifications = pgTable("app_notifications", {
  id: serial("id").primaryKey(),
  tenantId: integer("tenant_id").notNull().references(() => tenants.id),
  userId: integer("user_id").notNull().references(() => users.id),
  appId: integer("app_id").references(() => apps.id),
  kind: text("kind").notNull(), // app_published | feedback_reply | feedback_fixed
  body: text("body").notNull(),
  seenAt: timestamp("seen_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
