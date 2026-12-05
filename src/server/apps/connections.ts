import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { client as sql } from "@/db";
import type { Ctx } from "../context";
import { GatewayError } from "./resources";
import { webMenus, mockMenu } from "./web-menus";

/**
 * External services for mini apps.
 *  - Secrets are AES-256-GCM encrypted at rest (prod: KMS envelope encryption) and never leave the server.
 *  - Apps call platform.fetch(provider, req); the proxy checks the manifest (in the gateway), the path
 *    allowlist and rate limit, injects the key, and logs the call.
 *  - "managed" = the platform's own key (metered per tenant); "byok" = the tenant's key.
 */
/**
 * The connection catalog. Each entry is everything the platform needs to offer a service to mini apps:
 * what it is (for the builder and the plan card), how to call it (the agent's usage guide), and how the proxy
 * reaches it. Adding a service is one entry here plus its id in manifest.ts; the gateway, the Connect card, the
 * agent's list_connections tool and the system prompt all read from this catalog. (Production: rows in a table.)
 *  - "http" entries are plain APIs: base URL + path allowlist + how the key is attached.
 *  - "handler" entries are capabilities with server-side logic (e.g. reading a menu off a website).
 */
type Provider = {
  label: string;
  /** One line for the builder / plan card: what apps get from it. */
  description: string;
  /** Usage guide for the builder agent: exact calls, response shapes and limits. */
  docs: string;
  allowedPaths: RegExp[];
  managedKeyEnv: string;
  /**
   * Who brings the key. "platform": a capability Patty provides and pays for; it is on for every organization as soon
   * as the platform key exists, and nobody is asked for a key. "client": the organization connects its own account
   * (Connect card); the platform's key is only an option when one is configured.
   */
  keyOwner: "platform" | "client";
  mock?: (req: FetchReq, ctx: Ctx) => unknown;
} & (
  | { kind: "http"; baseUrl: string; authHeaders: (key: string) => Record<string, string> }
  | { kind: "handler"; run: (ctx: Ctx, req: FetchReq, key: string | undefined) => Promise<{ status: number; data: unknown }> }
);
type FetchReq = { path: string; method?: "GET" | "POST"; query?: Record<string, string | number>; body?: unknown; fieldMask?: string };

export const PROVIDERS: Record<string, Provider> = {
  google_places: {
    kind: "http",
    label: "Google Maps (Places)",
    description: "Nearby restaurants: name, address, location, rating, price level, website, what they serve, recent reviews. No menus or item prices.",
    docs: `# Google Places (connection "google_places", Places API v1, called through platform.fetch)
- Nearby search: platform.fetch("google_places", { path: "/v1/places:searchNearby", method: "POST", body: { includedTypes: ["restaurant"], maxResultCount: 20, locationRestriction: { circle: { center: { latitude, longitude }, radius: meters (≤50000) } } }, fieldMask: "places.id,places.displayName,places.formattedAddress,places.location,places.rating,places.userRatingCount,places.priceLevel,places.primaryTypeDisplayName,places.types" })
  → { status, data: { places: [{ id, displayName: { text }, formattedAddress, location: { latitude, longitude }, rating, userRatingCount, priceLevel ("PRICE_LEVEL_INEXPENSIVE" | "PRICE_LEVEL_MODERATE" | ...), primaryTypeDisplayName: { text } }] } }
- Text search: path "/v1/places:searchText", body { textQuery, locationBias? }. Place details: GET path "/v1/places/{id}" with a fieldMask.
- Place details for one place: platform.fetch("google_places", { path: "/v1/places/" + id, method: "GET", fieldMask: "editorialSummary,priceRange,websiteUri,reviews,servesBreakfast,servesBrunch,servesLunch,servesDinner,servesVegetarianFood,servesBeer,servesWine,servesCocktails,servesDessert,servesCoffee,takeout,delivery,dineIn" })
  → { status, data: { editorialSummary?: { text }, priceRange?: { startPrice: { units: "10" }, endPrice: { units: "20" } }, websiteUri?, reviews?: [{ rating, text: { text } }] (up to 5), servesLunch?: boolean, ... } }. Any field can be missing.
- Limits of the service: Google has NO menu field and no item prices. For another restaurant's actual menu items and prices, use the "web_menus" connection with the place id. Without it, anything the app says about their food or prices must come from the place details above (description, price range, what it serves, review texts), never from its name.`,
    baseUrl: "https://places.googleapis.com",
    allowedPaths: [/^\/v1\/places:searchNearby$/, /^\/v1\/places:searchText$/, /^\/v1\/places\/[A-Za-z0-9_-]+$/],
    authHeaders: (key) => ({ "X-Goog-Api-Key": key }),
    managedKeyEnv: "GOOGLE_MAPS_API_KEY",
    keyOwner: "client",
    mock: mockPlaces,
  },
  web_menus: {
    kind: "handler",
    label: "Web menu reader",
    description: "A restaurant's published menu items and prices, read from its official website (web pages, PDFs and menu images). Needs Google Maps too, to know which website belongs to which restaurant.",
    docs: `# Web menus (connection "web_menus", called through platform.fetch; always declare "google_places" with it)
- One restaurant's menu: platform.fetch("web_menus", { path: "/menu", query: { placeId } })   // placeId = a Google place id from google_places. You cannot pass a URL.
  → { status, data: { placeId, name, website, status: "ok" | "no_website" | "no_menu_found" | "unreadable", note, items: [{ section: string | null, name: string, price: number | null, description: string | null, sourceUrl: string }], sourceUrls: string[], fetchedAt: ISO string, cached: boolean, dropped: number } }
- Add refresh: "1" to the query to read the website again instead of using the saved copy (saved for 7 days). Only on a button press.
- The data is real or blank, never guessed: an item is only returned if it was found on the restaurant's own website, and "price" is null when no price is published for it. When status is not "ok", items is empty: show the "note" for that restaurant and leave its prices blank. Never fill gaps with estimates, typical prices or AI guesses, and tell the AI helper the same if you pass menus into a prompt.
- Reading a website takes 5–40 seconds the first time. Load one restaurant at a time when the user picks it or presses a button (never all nearby places on load), show progress, and keep earlier results on screen.
- Always show where it came from: a link to sourceUrls[0] and the fetchedAt date next to each restaurant's menu.`,
    allowedPaths: [/^\/menu$/],
    managedKeyEnv: "FIRECRAWL_API_KEY",
    keyOwner: "platform",
    run: (ctx, req, key) => webMenus(ctx, req, { readerKey: key, placesKey: () => resolveKey(ctx.tenantId, "google_places") }),
    mock: (req) => mockMenu(String(req.query?.placeId ?? "mock_0")),
  },
};

// ── encryption ───────────────────────────────────────────────────────────
const MASTER = createHash("sha256").update(process.env.CONNECTIONS_MASTER_KEY ?? "dev-only-master-key-change-me").digest();
export function encrypt(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", MASTER, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}
function decrypt(blob: string) {
  const b = Buffer.from(blob, "base64");
  const d = createDecipheriv("aes-256-gcm", MASTER, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}

// ── connection management (corporate only) ───────────────────────────────
export async function getConnection(tenantId: number, provider: string) {
  const p = PROVIDERS[provider];
  // Platform-provided capabilities need no setup by the organization: connected whenever the platform key exists.
  if (p?.keyOwner === "platform") return process.env[p.managedKeyEnv] ? { id: 0, provider, mode: "managed" as const, secret_last4: null, created_at: null } : null;
  const [c] = await sql`select id, provider, mode, secret_last4, created_at from connections where tenant_id = ${tenantId} and provider = ${provider} order by id desc limit 1`;
  return c ?? null;
}

export async function saveConnection(ctx: Ctx, provider: string, mode: "managed" | "byok", secret?: string) {
  if (ctx.role !== "corporate") throw new GatewayError("Only corporate can connect services.");
  if (!PROVIDERS[provider]) throw new GatewayError(`Unknown service "${provider}".`);
  if (PROVIDERS[provider].keyOwner === "platform") throw new GatewayError(`${PROVIDERS[provider].label} is provided by the platform. There's nothing to connect.`);
  if (mode === "byok" && (!secret || secret.trim().length < 8)) throw new GatewayError("Enter a valid API key.");
  if (mode === "managed" && !managedAvailable(provider)) throw new GatewayError("There's no platform key for this service. Paste your own key.");
  if (mode === "byok") {
    const err = await validateKey(provider, secret!.trim());
    if (err) throw new GatewayError(`That key didn't work: ${err}`);
  }
  await sql`delete from connections where tenant_id = ${ctx.tenantId} and provider = ${provider}`;
  await sql`insert into connections (tenant_id, provider, mode, secret_ciphertext, secret_last4, created_by)
    values (${ctx.tenantId}, ${provider}, ${mode}, ${mode === "byok" ? encrypt(secret!.trim()) : null},
            ${mode === "byok" ? secret!.trim().slice(-4) : null}, ${ctx.user.id})`;
}

export async function removeConnection(ctx: Ctx, provider: string) {
  if (ctx.role !== "corporate") throw new GatewayError("Only corporate can disconnect services.");
  if (!PROVIDERS[provider]) throw new GatewayError(`Unknown service "${provider}".`);
  if (PROVIDERS[provider].keyOwner === "platform") throw new GatewayError(`${PROVIDERS[provider].label} is provided by the platform and can't be disconnected here.`);
  await sql`delete from connections where tenant_id = ${ctx.tenantId} and provider = ${provider}`;
}

/**
 * Everything the Settings → Connections page shows for an organization, in four queries: each catalog entry with its
 * status, who connected it, 30-day usage from the audit log, and the apps whose plan declares it. Never returns a key.
 */
export async function connectionsOverview(ctx: Ctx) {
  if (ctx.role !== "corporate") throw new GatewayError("Only corporate can manage connections.");
  const [rows, usage, apps, recent] = await Promise.all([
    sql`select c.provider, c.mode, c.secret_last4, c.created_at, u.name as connected_by
        from connections c join users u on u.id = c.created_by where c.tenant_id = ${ctx.tenantId} order by c.id`,
    sql`select provider, count(*)::int as calls, count(*) filter (where status = 0 or status >= 400)::int as errors,
               round(avg(duration_ms))::int as avg_ms, max(created_at) as last_used
        from connection_calls where tenant_id = ${ctx.tenantId} and created_at > now() - interval '30 days' group by provider`,
    sql`select a.id, a.name, a.status, v.manifest->'connections' as connections
        from apps a join app_versions v on v.id = coalesce(a.published_version_id, a.draft_version_id)
        where a.tenant_id = ${ctx.tenantId} and jsonb_array_length(coalesce(v.manifest->'connections', '[]'::jsonb)) > 0 order by a.name`,
    sql`select k.provider, k.path, k.status, k.duration_ms, k.created_at, a.name as app, u.name as user_name
        from connection_calls k join apps a on a.id = k.app_id join users u on u.id = k.user_id
        where k.tenant_id = ${ctx.tenantId} order by k.id desc limit 12`,
  ]);
  const services = Object.entries(PROVIDERS).map(([id, p]) => {
    const row = rows.findLast((r) => r.provider === id);
    const connected = p.keyOwner === "platform" ? Boolean(process.env[p.managedKeyEnv]) : Boolean(row);
    const u = usage.find((x) => x.provider === id);
    return {
      id, label: p.label, description: p.description, keyOwner: p.keyOwner, connected,
      mode: (row?.mode ?? null) as "managed" | "byok" | null, last4: (row?.secret_last4 ?? null) as string | null,
      connectedBy: (row?.connected_by ?? null) as string | null, connectedAt: (row?.created_at ?? null) as Date | null,
      managedAvailable: managedAvailable(id),
      usage: u ? { calls: u.calls as number, errors: u.errors as number, avgMs: u.avg_ms as number, lastUsed: u.last_used as Date } : null,
      apps: apps.filter((a) => Array.isArray(a.connections) && a.connections.includes(id)).map((a) => ({ id: a.id as number, name: a.name as string, published: a.status === "published" })),
    };
  });
  const ai = usage.find((x) => x.provider === "openai");
  return {
    services,
    ai: ai ? { calls: ai.calls as number, errors: ai.errors as number, avgMs: ai.avg_ms as number, lastUsed: ai.last_used as Date } : null,
    recent: recent.map((r) => ({ service: r.provider === "openai" ? "AI helper" : PROVIDERS[r.provider]?.label ?? r.provider, path: r.path as string, status: r.status as number, ms: r.duration_ms as number, at: r.created_at as Date, app: r.app as string, user: r.user_name as string })),
  };
}

/**
 * Check a key before saving it, so a bad key fails in the builder (with the provider's error), not in front of a GM.
 * Returns null when the key works.
 */
export async function validateKey(provider: string, key: string): Promise<string | null> {
  if (provider === "google_places") {
    try {
      const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
        method: "POST",
        headers: { "content-type": "application/json", "X-Goog-Api-Key": key, "X-Goog-FieldMask": "places.id" },
        body: JSON.stringify({ textQuery: "restaurant", pageSize: 1 }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) return null;
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      return body?.error?.message ?? `Google returned ${res.status}.`;
    } catch {
      return "Couldn't reach Google to check the key. Try again.";
    }
  }
  if (provider === "web_menus") {
    try {
      // Reads no page and spends no credits: only the key is checked.
      const res = await fetch("https://api.firecrawl.dev/v2/team/credit-usage", { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
      if (res.status === 401 || res.status === 403) return "The reader service didn't accept this key.";
      return null;
    } catch {
      return "Couldn't reach the reader service to check the key. Try again.";
    }
  }
  return null;
}

/** The key a tenant's connection uses (their own, or the platform's). Server-side only; never returned to an app. */
export async function resolveKey(tenantId: number, provider: string): Promise<string | undefined> {
  const conn = await getConnection(tenantId, provider);
  if (!conn) return undefined;
  if (conn.mode !== "byok") return process.env[PROVIDERS[provider].managedKeyEnv];
  const [row] = await sql`select secret_ciphertext from connections where id = ${conn.id}`;
  return decrypt(row.secret_ciphertext);
}

export function managedAvailable(provider: string) {
  const p = PROVIDERS[provider];
  return Boolean(p && (process.env[p.managedKeyEnv] || (process.env.MOCK_PROVIDERS === "1" && p.mock)));
}

// ── proxy ────────────────────────────────────────────────────────────────
const rate = new Map<string, { windowStart: number; n: number }>();
const LIMIT_PER_MIN = 60;

export async function proxyFetch(ctx: Ctx, appId: number, provider: string, req: FetchReq, opts: { draft?: boolean } = {}) {
  const p = PROVIDERS[provider];
  if (!p) throw new GatewayError(`Unknown service "${provider}".`);
  if (!req?.path || !p.allowedPaths.some((re) => re.test(req.path))) throw new GatewayError(`Path "${req?.path}" is not allowed for ${p.label}.`);
  const conn = await getConnection(ctx.tenantId, provider);
  // Drafts in the builder work before the key is connected: sample data, clearly marked `_mock`.
  if (!conn && opts.draft && p.mock) return { status: 200, data: p.mock(req, ctx) };
  if (!conn) throw new GatewayError(`${p.label} isn't connected yet. Ask your corporate team to connect it.`);

  const k = `${ctx.tenantId}:${provider}`, now = Date.now(), w = rate.get(k);
  if (!w || now - w.windowStart > 60_000) rate.set(k, { windowStart: now, n: 1 });
  else if (++w.n > LIMIT_PER_MIN) throw new GatewayError("Too many requests to this service. Try again in a minute.");

  const key = await resolveKey(ctx.tenantId, provider);

  const started = Date.now();
  let status = 0, data: unknown;
  try {
    if (!key && process.env.MOCK_PROVIDERS === "1" && p.mock) {
      status = 200; data = p.mock(req, ctx);
    } else if (p.kind === "handler") {
      ({ status, data } = await p.run(ctx, req, key));
    } else {
      if (!key) throw new GatewayError(`${p.label} has no API key configured.`);
      const url = new URL(p.baseUrl + req.path);
      for (const [qk, qv] of Object.entries(req.query ?? {})) url.searchParams.set(qk, String(qv));
      const res = await fetch(url, {
        method: req.method ?? (req.body ? "POST" : "GET"),
        headers: { "content-type": "application/json", ...p.authHeaders(key), ...(req.fieldMask ? { "X-Goog-FieldMask": req.fieldMask } : {}) },
        body: req.body ? JSON.stringify(req.body) : undefined,
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
      data = await res.json().catch(() => null);
    }
    return { status, data };
  } finally {
    await sql`insert into connection_calls (tenant_id, app_id, user_id, provider, path, status, duration_ms)
      values (${ctx.tenantId}, ${appId}, ${ctx.user.id}, ${provider}, ${req.path}, ${status}, ${Date.now() - started})`;
  }
}

// ── deterministic mock for offline demos (MOCK_PROVIDERS=1 and no key) ────
const MOCK_NAMES = ["Chipotle Mexican Grill", "Taqueria La Bamba", "Tacos El Gordo", "Sweetgreen", "Cava", "El Farolito", "Qdoba", "Pollo Loco", "Tender Greens", "Mendocino Farms", "Taco Bell Cantina", "La Victoria Taqueria"];

/** Sample Place Details (same shape as Google's) so the comparison works in a draft before the key is connected. */
function mockPlaceDetails(id: string) {
  const i = Number(id.split("_").pop()) || 0;
  const name = MOCK_NAMES[i % MOCK_NAMES.length];
  const cheap = i % 2 === 0, mexican = i % 3 !== 0;
  const review = (rating: number, text: string) => ({ rating, text: { text }, relativePublishTimeDescription: "a month ago" });
  return {
    id, displayName: { text: name }, websiteUri: "https://example.com/" + name.toLowerCase().replace(/[^a-z]+/g, "-"),
    editorialSummary: { text: mexican ? "Counter-serve spot for burritos, tacos and bowls, with a salsa bar and quick lunch service." : "Fast-casual chain known for salads, grain bowls and seasonal sides." },
    priceLevel: cheap ? "PRICE_LEVEL_INEXPENSIVE" : "PRICE_LEVEL_MODERATE",
    priceRange: { startPrice: { currencyCode: "USD", units: cheap ? "10" : "15" }, endPrice: { currencyCode: "USD", units: cheap ? "15" : "25" } },
    servesLunch: true, servesDinner: true, servesBreakfast: i % 4 === 0, servesVegetarianFood: true, servesBeer: i % 2 === 1, servesDessert: i % 3 === 0,
    takeout: true, delivery: true, dineIn: true,
    reviews: mexican
      ? [review(5, "The super burrito is huge for the price and the al pastor tacos are the best around. Breakfast burritos on weekends too."),
         review(4, "Love the salsa bar and the $9.99 two-taco lunch combo. Line moves fast at noon."),
         review(2, "Order was wrong twice on delivery and the chips were stale. Guac costs extra.")]
      : [review(5, "Harvest bowl and the seasonal sides are great. Lots of vegetarian and vegan options."),
         review(4, "A bit pricey at around $16 a bowl but portions are fair and the app ordering is quick."),
         review(2, "Ran out of chicken at 1pm and the wait was 20 minutes.")],
    _mock: true,
  };
}

function mockPlaces(req: FetchReq, ctx: Ctx) {
  const details = /^\/v1\/places\/([A-Za-z0-9_-]+)$/.exec(req.path);
  if (details) return mockPlaceDetails(details[1]);
  const body = (req.body ?? {}) as { locationRestriction?: { circle?: { center?: { latitude: number; longitude: number }; radius?: number } }; textQuery?: string };
  const c = body.locationRestriction?.circle?.center ?? { latitude: ctx.locations[0]?.lat ?? 37.33, longitude: ctx.locations[0]?.lng ?? -121.89 };
  const radius = body.locationRestriction?.circle?.radius ?? 1500;
  const names = MOCK_NAMES;
  const seed = Math.round(c.latitude * 1000 + c.longitude * 1000);
  const rnd = (i: number) => { const x = Math.sin(seed + i * 99) * 10000; return x - Math.floor(x); };
  const places = names.slice(0, 8 + (seed % 4)).map((name, i) => {
    const ang = rnd(i) * Math.PI * 2, dist = (0.15 + rnd(i + 50) * 0.8) * radius;
    return {
      id: `mock_${seed}_${i}`,
      displayName: { text: name, languageCode: "en" },
      formattedAddress: `${100 + Math.floor(rnd(i + 7) * 800)} ${["Main St", "1st St", "Market St", "Castro St", "University Ave"][i % 5]}`,
      location: { latitude: c.latitude + (dist * Math.sin(ang)) / 111_000, longitude: c.longitude + (dist * Math.cos(ang)) / (111_000 * Math.cos((c.latitude * Math.PI) / 180)) },
      rating: Math.round((3.6 + rnd(i + 3) * 1.3) * 10) / 10,
      userRatingCount: Math.floor(80 + rnd(i + 9) * 1900),
      priceLevel: ["PRICE_LEVEL_INEXPENSIVE", "PRICE_LEVEL_MODERATE"][i % 2],
      primaryTypeDisplayName: { text: i % 3 === 0 ? "Fast food restaurant" : "Mexican restaurant" },
      types: ["restaurant", "food"],
    };
  });
  return { places, _mock: true };
}
