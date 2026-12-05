/**
 * End-to-end check of the two connections, the way a mini app uses them (through the proxy, as the corporate user):
 *   google_places (the organization's own key, stored encrypted) → nearby restaurants
 *   web_menus (platform-provided reader)                         → each restaurant's menu, then again from the cache
 *
 * Run: npx tsx --conditions=react-server scripts/web-menus-e2e.ts
 * To connect the organization's Google key first (same checks and encryption as the Connect card):
 *   CONNECT_GOOGLE_KEY=<key> npx tsx --conditions=react-server scripts/web-menus-e2e.ts
 */
import "dotenv/config";
import { client as sql } from "../src/db";
import { ctxForUser } from "../src/server/context";
import { getConnection, proxyFetch, saveConnection } from "../src/server/apps/connections";
import type { MenuResult } from "../src/server/apps/web-menus";

type Place = { id: string; displayName?: { text?: string }; primaryTypeDisplayName?: { text?: string } };

async function main() {
  const [corp] = await sql`select id from users where role = 'corporate' order by id limit 1`;
  const ctx = (await ctxForUser(corp.id))!;
  if (process.env.CONNECT_GOOGLE_KEY) {
    await saveConnection(ctx, "google_places", "byok", process.env.CONNECT_GOOGLE_KEY);
    console.log("Saved the organization's Google Maps key (validated with Google, stored encrypted).");
  }
  for (const p of ["google_places", "web_menus"]) {
    const c = await getConnection(ctx.tenantId, p);
    console.log(`${p}: ${c ? `connected (${c.mode}${c.secret_last4 ? `, key ending ${c.secret_last4}` : ""})` : "NOT connected"}`);
  }
  const [stored] = await sql`select secret_ciphertext from connections where tenant_id = ${ctx.tenantId} and provider = 'google_places'`;
  if (stored) console.log(`stored form starts "${String(stored.secret_ciphertext).slice(0, 12)}…" (ciphertext, not the key)`);

  let [app] = await sql`select id from apps where tenant_id = ${ctx.tenantId} order by id limit 1`;
  if (!app) [app] = await sql`insert into apps (tenant_id, slug, name, summary, icon, status, created_by) values (${ctx.tenantId}, 'e2e-check', 'E2E check', 'Connection check', 'Sparkles', 'draft', ${ctx.user.id}) returning id`;

  const loc = ctx.locations.find((l) => l.name === "Downtown SJ") ?? ctx.locations[0];
  const near = await proxyFetch(ctx, app.id, "google_places", {
    path: "/v1/places:searchNearby", method: "POST",
    body: { includedTypes: ["mexican_restaurant"], maxResultCount: 6, locationRestriction: { circle: { center: { latitude: loc.lat, longitude: loc.lng }, radius: 1500 } } },
    fieldMask: "places.id,places.displayName,places.primaryTypeDisplayName",
  });
  const places = ((near.data as { places?: Place[] })?.places ?? []);
  console.log(`\nNearby ${loc.name}: HTTP ${near.status}, ${places.length} places${(near.data as { _mock?: boolean })?._mock ? " (SAMPLE DATA)" : ""}`);
  if (near.status !== 200) console.log(JSON.stringify(near.data).slice(0, 400));

  for (const p of places.slice(0, Number(process.env.N ?? 3))) {
    for (const pass of ["first read", "second read"]) {
      const t = Date.now();
      const r = (await proxyFetch(ctx, app.id, "web_menus", { path: "/menu", query: { placeId: p.id, ...(pass === "first read" ? { refresh: "1" } : {}) } })).data as MenuResult;
      console.log(`\n${p.displayName?.text} — ${pass}: status=${r.status} items=${r.items.length} priced=${r.items.filter((i) => i.price !== null).length} dropped=${r.dropped} cached=${r.cached} ${Math.round((Date.now() - t) / 100) / 10}s${r._mock ? " (SAMPLE DATA)" : ""}`);
      if (pass === "first read") {
        console.log(`  website: ${r.website ?? "none"} | source: ${r.sourceUrls[0] ?? "none"}\n  note: ${r.note}`);
        for (const i of r.items.slice(0, 4)) console.log(`   - [${i.section ?? ""}] ${i.name}: ${i.price ?? "(blank)"}`);
      }
    }
  }
  const calls = await sql`select provider, path, status, duration_ms from connection_calls where tenant_id = ${ctx.tenantId} order by id desc limit 4`;
  console.log("\nlast audit rows:", calls.map((c) => `${c.provider} ${c.path} ${c.status} ${c.duration_ms}ms`).join(" | "));
  await sql.end();
}
main().catch((e) => { console.error("FAILED:", (e as Error).message); process.exit(1); });
