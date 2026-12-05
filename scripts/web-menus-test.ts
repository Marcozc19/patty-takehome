/**
 * Checks the web_menus no-fabrication rule without any network: items and prices survive only if they are on the page.
 * Run: npx tsx --conditions=react-server scripts/web-menus-test.ts
 */
import { verify, mockMenu, type MenuItem } from "../src/server/apps/web-menus";

const page = `# Taquería El Sol — Menu
## Tacos
**Carne Asada Taco** — grilled steak, onion, cilantro  $4.75
Al Pastor Taco  4.50
| Super Burrito | 13.95 |
Crème Brûlée   $9
Horchata (ask for today's price)`;

const item = (name: string, price: number | null): MenuItem => ({ section: null, name, price, priceText: price === null ? null : `$${price}`, description: null, sourceUrl: "https://example.com/menu" });
const out = verify([
  item("Carne Asada Taco", 4.75),   // on the page with this price → kept
  item("Al Pastor Taco", 4.5),      // page says 4.50 → kept
  item("Super Burrito", 13.95),     // inside a table → kept
  item("Creme Brulee", 9),          // accents differ → kept
  item("Horchata", 3.5),            // item is there, price is not → kept, price blank
  item("Fish Taco", 5.25),          // not on the page → dropped
  item("Al Pastor Taco XL", 4.5),   // invented variant → dropped
  item("Super Burrito", 3.95),      // 3.95 only appears inside 13.95 → price blank
], page);

const got = out.map((i) => `${i.name}=${i.price}`);
const want = ["Carne Asada Taco=4.75", "Al Pastor Taco=4.5", "Super Burrito=13.95", "Creme Brulee=9", "Horchata=null", "Super Burrito=null"];
let failed = 0;
const check = (label: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"}  ${label}`); if (!ok) failed++; };
check("kept exactly the items that are on the page", JSON.stringify(got) === JSON.stringify(want));
if (JSON.stringify(got) !== JSON.stringify(want)) console.log("  got ", got, "\n  want", want);
check("sample menus are marked _mock", mockMenu("mock_1_1")._mock === true);
check("sample 'no website' case returns no items", mockMenu("mock_1_4").status === "no_website" && mockMenu("mock_1_4").items.length === 0);
process.exit(failed ? 1 : 0);
