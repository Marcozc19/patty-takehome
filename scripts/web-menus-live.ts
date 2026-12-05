/**
 * Live check of the web menu reader against a real restaurant website (uses FIRECRAWL_API_KEY; spends a few credits).
 * Run: npx tsx --conditions=react-server scripts/web-menus-live.ts https://restaurant.example
 */
import "dotenv/config";
import { readMenu } from "../src/server/apps/web-menus";

async function main() {
  const key = process.env.FIRECRAWL_API_KEY;
  if (!key) { console.log("FIRECRAWL_API_KEY is not set."); process.exit(1); }
  const usage = await fetch("https://api.firecrawl.dev/v2/team/credit-usage", { headers: { authorization: `Bearer ${key}` } });
  console.log("key check: HTTP", usage.status, usage.ok ? JSON.stringify(await usage.json()).slice(0, 160) : "");
  for (const url of process.argv.slice(2)) {
    const t = Date.now();
    try {
      const r = await readMenu(key, url);
      console.log(`\n${url}\n  status=${r.status} items=${r.items.length} priced=${r.items.filter((i) => i.price !== null).length} dropped=${r.dropped} in ${Math.round((Date.now() - t) / 1000)}s`);
      console.log(`  note: ${r.note}\n  sources: ${r.sourceUrls.join(", ") || "none"}`);
      for (const i of r.items.slice(0, 8)) console.log(`   - [${i.section ?? ""}] ${i.name}: ${i.price ?? "(blank)"}`);
    } catch (e) { console.log(`\n${url}\n  ERROR: ${(e as Error).message}`); }
  }
  process.exit(0);
}
main();
