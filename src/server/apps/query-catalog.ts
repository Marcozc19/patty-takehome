/**
 * The data catalog for app queries: the read-only views (schema `app_api`) a mini app's stored SQL may read.
 *
 * Each view exposes chosen columns of one platform table and filters rows itself, using values the gateway sets for
 * the transaction (`app.tenant_id`, `app.location_ids`, `app.role`). So a query with no WHERE clause still returns only
 * the asking user's rows. The role that runs app queries (`app_reader`) can read these views and nothing else.
 *
 * One source for three things: the database setup (scripts/app-api-setup.ts builds the views from it), the validator's
 * list of allowed names, and the guide the builder agent reads. Pure data: safe to import anywhere.
 */
export const API_SCHEMA = "app_api";
export const READER_ROLE = "app_reader";

type Col = [name: string, type: string, note?: string, /** SQL for the column when it isn't the same-named base column */ expr?: string];
export type ViewDef = {
  name: string;
  table: string;
  about: string;
  /** How rows are limited: by the user's locations, by tenant only, or corporate users only (still tenant-limited). */
  scope: "location" | "tenant" | "corporate";
  /** For location-scoped views: which column holds the location (default location_id). */
  locationColumn?: string;
  /** Extra row filter (SQL over alias t), e.g. for child rows that inherit their parent's location. */
  where?: string;
  cols: Col[];
};

const money = "integer, in cents (divide by 100 for dollars)";

export const VIEWS: ViewDef[] = [
  { name: "locations", table: "locations", scope: "location", locationColumn: "id", about: "The restaurants this person may see (one for a GM, all for corporate).",
    cols: [["id", "integer"], ["name", "text"], ["address", "text"], ["city", "text"], ["lat", "float"], ["lng", "float"], ["opened_at", "date"]] },
  { name: "reviews", table: "reviews", scope: "location", about: "Guest reviews from Google, Yelp and in-store surveys.",
    cols: [["id", "integer"], ["location_id", "integer"], ["source", "text", "google | yelp | internal", "t.source::text"], ["rating", "integer", "1 to 5"], ["author", "text"], ["body", "text"],
      ["created_at", "timestamptz"], ["replied", "boolean", "has the restaurant replied", "t.reply is not null"], ["replied_at", "timestamptz"]] },
  { name: "sales_daily", table: "daily_location_sales", scope: "location", about: "One row per restaurant per day: sales totals. Prefer this over orders for anything by day.",
    cols: [["location_id", "integer"], ["date", "date"], ["net_sales_cents", money], ["orders", "integer", "number of orders"], ["guests", "integer"],
      ["by_channel", "jsonb", "cents per channel: dine_in, takeout, doordash, ubereats"], ["by_daypart", "jsonb", "cents per daypart: breakfast, lunch, afternoon, dinner, late"]] },
  { name: "orders", table: "orders", scope: "location", about: "Every order (large: always filter by opened_at).",
    cols: [["id", "integer"], ["location_id", "integer"], ["opened_at", "timestamptz"], ["closed_at", "timestamptz"], ["channel", "text", "dine_in | takeout | doordash | ubereats", "t.channel::text"],
      ["daypart", "text", "breakfast | lunch | afternoon | dinner | late", "t.daypart::text"], ["guest_count", "integer"], ["subtotal_cents", money], ["discount_cents", money], ["tax_cents", money],
      ["tip_cents", money], ["total_cents", money], ["payment_method", "text", "card | cash | third_party", "t.payment_method::text"], ["status", "text", "closed | voided | refunded", "t.status::text"]] },
  { name: "order_items", table: "order_items", scope: "location", about: "Lines of each order (very large: join to orders and filter orders.opened_at).",
    cols: [["id", "integer"], ["location_id", "integer"], ["order_id", "integer", "orders.id"], ["menu_item_id", "integer", "menu_items.id"], ["quantity", "integer"], ["unit_price_cents", money],
      ["is_comp", "boolean"], ["is_void", "boolean"]] },
  { name: "menu_items", table: "menu_items", scope: "tenant", about: "The brand's menu (same for every restaurant).",
    cols: [["id", "integer"], ["name", "text"], ["category", "text"], ["description", "text"], ["price_cents", money], ["is_active", "boolean"]] },
  { name: "suppliers", table: "suppliers", scope: "tenant", about: "Suppliers the brand buys from.",
    cols: [["id", "integer"], ["name", "text"], ["category", "text"]] },
  { name: "ingredients", table: "ingredients", scope: "tenant", about: "Ingredients. The unit cost is blank for anyone who isn't corporate.",
    cols: [["id", "integer"], ["name", "text"], ["unit", "text"], ["supplier_category", "text"],
      ["cost_per_unit_cents", "numeric, in cents; null unless corporate", undefined, `case when ${API_SCHEMA}.is_corporate() then t.cost_per_unit_cents end`]] },
  { name: "purchase_orders", table: "purchase_orders", scope: "location", about: "Purchase orders placed with suppliers.",
    cols: [["id", "integer"], ["location_id", "integer"], ["supplier_id", "integer", "suppliers.id"], ["ordered_at", "timestamptz"], ["expected_at", "timestamptz"], ["received_at", "timestamptz", "null until received"],
      ["status", "text", "draft | ordered | received", "t.status::text"], ["total_cents", money]] },
  { name: "purchase_order_lines", table: "purchase_order_lines", scope: "tenant", about: "Lines of each purchase order.",
    where: `exists (select 1 from public.purchase_orders po where po.id = t.purchase_order_id and po.location_id = any(${API_SCHEMA}.location_ids()))`,
    cols: [["id", "integer"], ["purchase_order_id", "integer", "purchase_orders.id"], ["ingredient_id", "integer", "ingredients.id"], ["quantity", "float"], ["unit_cost_cents", "numeric, in cents"]] },
  { name: "employees", table: "employees", scope: "location", about: "Staff at each restaurant. Pay rates are not available.",
    cols: [["id", "integer"], ["location_id", "integer"], ["name", "text"], ["role", "text"]] },
  { name: "shifts", table: "shifts", scope: "location", about: "Worked shifts with their labor cost.",
    cols: [["id", "integer"], ["location_id", "integer"], ["employee_id", "integer", "employees.id"], ["clock_in", "timestamptz"], ["clock_out", "timestamptz"], ["labor_cost_cents", money]] },
  { name: "operating_expenses", table: "operating_expenses", scope: "location", about: "Monthly rent, utilities, marketing, repairs, software and insurance per restaurant.",
    cols: [["location_id", "integer"], ["month", "date", "first day of the month"], ["category", "text"], ["amount_cents", money]] },
  { name: "recipes", table: "recipes", scope: "corporate", about: "Recipe per menu item. Corporate only: empty for everyone else.",
    cols: [["id", "integer"], ["menu_item_id", "integer", "menu_items.id"], ["yield_portions", "integer"], ["prep_notes", "text"]] },
  { name: "recipe_ingredients", table: "recipe_ingredients", scope: "corporate", about: "Ingredient quantities per recipe. Corporate only: empty for everyone else.",
    cols: [["id", "integer"], ["recipe_id", "integer", "recipes.id"], ["ingredient_id", "integer", "ingredients.id"], ["quantity", "float"]] },
];

export const VIEW_NAMES = new Set(VIEWS.map((v) => v.name));

/** The catalog as the builder agent reads it. */
export function catalogGuide(): string {
  return VIEWS.map((v) => `- ${v.name}: ${v.about}\n    ${v.cols.map(([n, t, note]) => `${n} (${t}${note ? `; ${note}` : ""})`).join(", ")}`).join("\n");
}

/** The SQL that creates one view. Rows are limited inside the view, so no query can widen them. */
export function viewSql(v: ViewDef): string {
  const cols = v.cols.map(([name, , , expr]) => (expr ? `${expr} as ${name}` : `t.${name}`)).join(", ");
  const filters = [`t.tenant_id = ${API_SCHEMA}.tenant_id()`];
  if (v.scope === "location") filters.push(`t.${v.locationColumn ?? "location_id"} = any(${API_SCHEMA}.location_ids())`);
  if (v.scope === "corporate") filters.push(`${API_SCHEMA}.is_corporate()`);
  if (v.where) filters.push(v.where);
  return `create view ${API_SCHEMA}.${v.name} with (security_barrier = true) as select ${cols} from public.${v.table} t where ${filters.join(" and ")}`;
}
