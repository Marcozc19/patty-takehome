export const runtime = "nodejs";

/**
 * Map tiles for mini apps, fetched by the platform and cached.
 * Apps run in a sandboxed frame, and OpenStreetMap's tile servers refuse image requests that come straight from it
 * ("403 Access blocked"). So the shared runtime points every map at this route instead: the platform asks for the tile
 * with a proper User-Agent, and the CDN keeps it for a week, which also keeps the load on the tile servers low.
 * Public on purpose (the app frame has no cookies); it only ever returns map images.
 */
const UPSTREAM = process.env.MAP_TILE_URL ?? "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const USER_AGENT = process.env.MAP_TILE_USER_AGENT ?? "PattyPlatform/1.0 (restaurant operations mini apps; map tiles cached server-side)";

export async function GET(_req: Request, { params }: { params: Promise<{ z: string; x: string; y: string }> }) {
  const p = await params;
  const z = Number(p.z), x = Number(p.x), y = Number(p.y.replace(/\.png$/, ""));
  const max = 2 ** z;
  if (![z, x, y].every(Number.isInteger) || z < 0 || z > 19 || x < 0 || y < 0 || x >= max || y >= max) return new Response("Bad tile", { status: 400 });

  const url = UPSTREAM.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y));
  let res: Response;
  try {
    res = await fetch(url, { headers: { "user-agent": USER_AGENT, accept: "image/png,image/*" }, signal: AbortSignal.timeout(10_000) });
  } catch {
    return new Response("Map tile unavailable", { status: 502, headers: { "cache-control": "no-store" } });
  }
  if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("image/")) {
    return new Response("Map tile unavailable", { status: 502, headers: { "cache-control": "no-store" } });
  }
  return new Response(res.body, {
    headers: {
      "content-type": res.headers.get("content-type") ?? "image/png",
      "cache-control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=2592000",
    },
  });
}
