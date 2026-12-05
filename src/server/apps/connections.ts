import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { client as sql } from "@/db";
import type { Ctx } from "../context";
import { GatewayError } from "./resources";

/**
 * External services for mini apps.
 *  - Secrets are AES-256-GCM encrypted at rest (prod: KMS envelope encryption) and never leave the server.
 *  - Apps call platform.fetch(provider, req); the proxy checks the manifest (in the gateway), the path
 *    allowlist and rate limit, injects the key, and logs the call.
 *  - "managed" = the platform's own key (metered per tenant); "byok" = the tenant's key.
 */
type Provider = {
  label: string;
  baseUrl: string;
  allowedPaths: RegExp[];
  authHeaders: (key: string) => Record<string, string>;
  managedKeyEnv: string;
  mock?: (req: FetchReq, ctx: Ctx) => unknown;
};
type FetchReq = { path: string; method?: "GET" | "POST"; query?: Record<string, string | number>; body?: unknown; fieldMask?: string };

export const PROVIDERS: Record<string, Provider> = {
  google_places: {
    label: "Google Maps (Places)",
    baseUrl: "https://places.googleapis.com",
    allowedPaths: [/^\/v1\/places:searchNearby$/, /^\/v1\/places:searchText$/, /^\/v1\/places\/[A-Za-z0-9_-]+$/],
    authHeaders: (key) => ({ "X-Goog-Api-Key": key }),
    managedKeyEnv: "GOOGLE_MAPS_API_KEY",
    mock: mockPlaces,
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
  const [c] = await sql`select id, provider, mode, secret_last4, created_at from connections where tenant_id = ${tenantId} and provider = ${provider} order by id desc limit 1`;
  return c ?? null;
}

export async function saveConnection(ctx: Ctx, provider: string, mode: "managed" | "byok", secret?: string) {
  if (ctx.role !== "corporate") throw new GatewayError("Only corporate can connect services.");
  if (!PROVIDERS[provider]) throw new GatewayError(`Unknown service "${provider}".`);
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
  return null;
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

  let key: string | undefined;
  if (conn.mode === "byok") {
    const [row] = await sql`select secret_ciphertext from connections where id = ${conn.id}`;
    key = decrypt(row.secret_ciphertext);
  } else key = process.env[p.managedKeyEnv];

  const started = Date.now();
  let status = 0, data: unknown;
  try {
    if (!key && process.env.MOCK_PROVIDERS === "1" && p.mock) {
      status = 200; data = p.mock(req, ctx);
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
