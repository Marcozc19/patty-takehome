/**
 * @platform/sdk — the ONLY way a mini app talks to the outside world.
 * Mini apps run in a sandboxed iframe with no network access; every call below is
 * relayed to the platform gateway, which applies the current user's permissions
 * (a GM only ever sees their own location) and the scopes approved in the app's plan.
 *
 * Money is in dollars (numbers), dates are "YYYY-MM-DD" strings, timestamps are ISO strings.
 */
declare module "@platform/sdk" {
  // ── Context (available synchronously) ──────────────────────────────────
  /** "corporate" sees every location. "gm", "agm" (assistant GM) and "kitchen_manager" work at one location and see only that one. */
  export type Role = "corporate" | "gm" | "agm" | "kitchen_manager";
  export interface Location { id: number; name: string; address: string; city: string; lat: number; lng: number }
  export interface User { id: number; name: string; title: string; role: Role; locationId: number | null }
  export interface PlatformContext {
    user: User;
    /** Locations this user can see. GM / assistant GM / kitchen manager → exactly one. Corporate → all of the brand's locations. */
    locations: Location[];
    tenant: { name: string; cuisine: string };
    /** Latest date with sales data (data is loaded nightly). Use as "today" for date math. */
    dataThrough: string;
    app: { id: number; name: string; version: number };
  }

  // ── Read-only platform data ────────────────────────────────────────────
  export interface Review { id: number; locationId: number; locationName: string; source: "google" | "yelp" | "internal"; rating: 1 | 2 | 3 | 4 | 5; author: string; body: string; createdAt: string; date: string; replied: boolean }
  export interface DailySales { date: string; locationId: number; locationName: string; netSales: number; orders: number; guests: number; avgTicket: number; byChannel: Record<"dine_in" | "takeout" | "doordash" | "ubereats", number>; byDaypart: Record<string, number> }
  export interface MenuItem { id: number; name: string; category: string; description: string; price: number; /** corporate only */ plateCost?: number; /** corporate only */ foodCostPct?: number }
  export interface LocationPnl { locationId: number; locationName: string; revenue: number; foodCost: number; labor: number; deliveryFees: number; operating: number; net: number; netMarginPct: number; foodCostPct: number; laborPct: number; orders: number; avgTicket: number }
  export interface PurchaseOrder { id: number; locationId: number; locationName: string; supplier: string; category: string; status: "draft" | "ordered" | "received"; orderedAt: string; expectedDate: string; total: number }
  export interface DailyLabor { date: string; locationId: number; locationName: string; hours: number; cost: number; shifts: number }

  export interface Resources {
    locations: { params: Record<string, never>; row: Location };
    /** from/to are inclusive dates. Default: last 30 days. limit ≤ 1000 (default 500). */
    reviews: { params: { from?: string; to?: string; locationId?: number; minRating?: number; maxRating?: number; limit?: number }; row: Review };
    sales_daily: { params: { from?: string; to?: string; locationId?: number }; row: DailySales };
    menu: { params: { category?: string }; row: MenuItem };
    /** P&L per location for a date range (default: last 4 full weeks). */
    pnl: { params: { from?: string; to?: string }; row: LocationPnl };
    purchases: { params: { from?: string; to?: string; status?: "draft" | "ordered" | "received"; locationId?: number }; row: PurchaseOrder };
    labor_daily: { params: { from?: string; to?: string; locationId?: number }; row: DailyLabor };
  }
  export type ResourceName = keyof Resources;

  // ── App-owned storage (collections declared in the app's plan) ─────────
  /** Every record carries these fields in addition to your own data. */
  export interface RecordMeta { id: number; locationId: number | null; createdById: number; createdByName: string; createdAt: string; updatedAt: string }
  export type StoredRecord<T> = T & RecordMeta;
  export interface Collection<T extends object = Record<string, unknown>> {
    /** Records visible to the current user (GM: own location + brand-level; corporate: all). `where` = exact match on your fields. */
    list(opts?: { where?: Partial<T>; locationId?: number; limit?: number }): Promise<StoredRecord<T>[]>;
    /** GM records are saved to their own location. Corporate may pass a locationId, or null for a brand-level record. */
    insert(data: T, opts?: { locationId?: number | null }): Promise<StoredRecord<T>>;
    update(id: number, patch: Partial<T>): Promise<StoredRecord<T>>;
    remove(id: number): Promise<void>;
  }

  // ── Settings (declared in the plan; edited by corporate in a form) ─────
  export type SettingValue = string | number | boolean;

  // ── Inputs (declared in the plan; filled in by the user on the "Use" form) ──
  /** A `location` input: one of the user's locations, or custom coordinates (locationId null). */
  export interface PlaceInput { locationId: number | null; name: string; lat: number; lng: number }
  /** text/textarea/select/month ("YYYY-MM")/date ("YYYY-MM-DD") → string; number → number | null; boolean → boolean; location → PlaceInput. */
  export type InputValue = string | number | boolean | PlaceInput | null;

  // ── External services & AI ─────────────────────────────────────────────
  export interface FetchRequest { path: string; method?: "GET" | "POST"; query?: Record<string, string | number>; body?: unknown; /** for Google APIs: X-Goog-FieldMask */ fieldMask?: string }
  export interface FetchResponse<T = unknown> { status: number; data: T }

  export interface Platform {
    context: PlatformContext;
    data: {
      query<R extends ResourceName>(resource: R, params?: Resources[R]["params"]): Promise<Resources[R]["row"][]>;
      /**
       * Run one of this app's own stored queries (declared in the manifest as `queries: [{ name, description, sql, params }]`).
       * Pass the query's name and a value for each of its parameters; rows come back with the column names the query's SELECT gives.
       * The SQL is fixed when the app is built: it can't be sent or changed at run time. Rows are always limited to what this
       * user may see. Money columns ending in `_cents` are cents. At most 2,000 rows. Rejects with a plain message on failure.
       */
      run<T = Record<string, unknown>>(name: string, params?: Record<string, string | number | boolean | null>): Promise<T[]>;
    };
    store<T extends object = Record<string, unknown>>(collection: string): Collection<T>;
    /** Resolved settings for the user's own location (GM) or brand defaults (corporate). */
    settings: Record<string, SettingValue>;
    /** Resolved settings for a specific location (includes per-location overrides). */
    settingsFor(locationId: number): Record<string, SettingValue>;
    /**
     * What the user entered on the platform's input form before the app opened (validated by the platform).
     * Keys are the `inputs[].key` values in the manifest. The app does NOT render its own form for these.
     */
    inputs: Record<string, InputValue>;
    /** Call an external service through the platform proxy. The API key is added server-side. */
    fetch<T = unknown>(connection: string, req: FetchRequest): Promise<FetchResponse<T>>;
    /**
     * Text-only AI helper (no tools, no data access).
     * For structured results, declare the shape in the manifest (`aiOutputs: [{ name, description, schema }]`) and pass its
     * name as `output`: the platform forces the reply to match that shape and validates it, then returns it as `data`
     * (every declared field is present). The shape is fixed when the app is built; it can't be sent at run time.
     * Rejects with a plain message if the AI is unavailable or the reply didn't match: catch it and show it.
     */
    ai: { complete<T = unknown>(req: { prompt: string; system?: string; maxTokens?: number; output?: string }): Promise<{ text: string; data?: T }> };
  }
  export const platform: Platform;

  // ── React hooks (preferred inside components) ──────────────────────────
  export function useData<R extends ResourceName>(resource: R, params?: Resources[R]["params"]):
    { data: Resources[R]["row"][] | undefined; loading: boolean; error: string | null; reload: () => void };
  /** Hook form of platform.data.run: runs the stored query and re-runs it when the params change. */
  export function useQuery<T = Record<string, unknown>>(name: string, params?: Record<string, string | number | boolean | null>):
    { data: T[] | undefined; loading: boolean; error: string | null; reload: () => void };
  export function useCollection<T extends object = Record<string, unknown>>(collection: string, opts?: { where?: Partial<T>; locationId?: number }):
    { records: StoredRecord<T>[]; loading: boolean; error: string | null; reload: () => void; collection: Collection<T> };
}
