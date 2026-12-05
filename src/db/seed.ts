/**
 * Deterministic seed for the restaurant platform.
 * - 2 tenants, 7 locations at real Bay Area street addresses (approx. coordinates)
 * - 26 weeks of POS orders, labor shifts, purchases (derived from recipe usage), reviews, opex
 * - Story: Downtown SJ (Taco Fiesta) is declining over the last ~8 weeks —
 *   ratings drop, sales slip, labor stays flat (labor % rises), waste rises (food-cost variance).
 *
 * Run: npm run db:seed
 */
import "dotenv/config";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL!, { max: 4, prepare: false });

// ── deterministic RNG ─────────────────────────────────────────────────────
let _s = 20261205;
const rand = () => {
  _s |= 0; _s = (_s + 0x6d2b79f5) | 0;
  let t = Math.imul(_s ^ (_s >>> 15), 1 | _s);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (a: number, b: number) => a + rand() * (b - a);
const int = (a: number, b: number) => Math.floor(between(a, b + 1));
const pick = <T,>(arr: readonly T[]) => arr[Math.floor(rand() * arr.length)];
const normal = (mean: number, sd: number) => {
  const u = 1 - rand(), v = rand();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
};
const weighted = <T,>(entries: [T, number][]) => {
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let r = rand() * total;
  for (const [v, w] of entries) { if ((r -= w) <= 0) return v; }
  return entries[entries.length - 1][0];
};

// ── time helpers (America/Los_Angeles; DST ends 2026-11-01) ───────────────
const TODAY = new Date("2026-12-05T00:00:00Z");
const DAYS = Number(process.env.SEED_DAYS ?? 182); // SEED_DAYS=63 is the smallest that still fills both 4-week periods
const START = new Date(TODAY.getTime() - DAYS * 86400000);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const laOffset = (day: string) => (day < "2026-11-01" ? "-07:00" : "-08:00");
const laTs = (day: string, hour: number, minute: number) => {
  const h = Math.floor(hour), m = Math.min(59, Math.floor(minute));
  return new Date(`${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00${laOffset(day)}`);
};
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);

// ── static catalog ────────────────────────────────────────────────────────
type Ing = [name: string, unit: string, costCents: number, category: string];
type Item = { name: string; category: string; price: number; desc: string; weight: number; recipe: [string, number][]; prep: string };

const BRANDS: {
  tenant: { name: string; slug: string; cuisine: string; accent: string; taxRate: number };
  corporate: [string, string];
  locations: { name: string; address: string; city: string; lat: number; lng: number; opened: string; gm: string;
    baseOrders: number; weekendFactor: number; rating: number; variance: number; rent: number }[];
  ingredients: Ing[];
  suppliers: [string, string][];
  menu: Item[];
  dayparts: [string, number][];
  avgRate: number;
}[] = [
  {
    tenant: { name: "Taco Fiesta", slug: "taco-fiesta", cuisine: "Mexican, fast casual", accent: "#ea580c", taxRate: 0.09375 },
    corporate: ["Priya Shah", "VP of Operations"],
    locations: [
      { name: "Santana Row", address: "377 Santana Row, San Jose, CA 95128", city: "San Jose", lat: 37.3213, lng: -121.9479, opened: "2021-04-12", gm: "Daniel Ortiz", baseOrders: 215, weekendFactor: 1.25, rating: 4.5, variance: 0.03, rent: 14500 },
      { name: "Downtown SJ", address: "300 S 1st St, San Jose, CA 95113", city: "San Jose", lat: 37.3303, lng: -121.8863, opened: "2019-09-03", gm: "Mei Chen", baseOrders: 240, weekendFactor: 1.1, rating: 4.35, variance: 0.04, rent: 12000 },
      { name: "Mountain View", address: "250 Castro St, Mountain View, CA 94041", city: "Mountain View", lat: 37.3936, lng: -122.079, opened: "2022-02-20", gm: "Marcus Webb", baseOrders: 185, weekendFactor: 1.15, rating: 4.4, variance: 0.025, rent: 13000 },
      { name: "Palo Alto", address: "400 University Ave, Palo Alto, CA 94301", city: "Palo Alto", lat: 37.4483, lng: -122.1588, opened: "2023-06-01", gm: "Sofia Alvarez", baseOrders: 200, weekendFactor: 1.2, rating: 4.6, variance: 0.02, rent: 17500 },
    ],
    ingredients: [
      ["Corn tortilla", "each", 6, "Dry goods"], ["Flour tortilla 12in", "each", 22, "Dry goods"],
      ["Carne asada", "oz", 58, "Protein"], ["Chicken thigh", "oz", 28, "Protein"], ["Al pastor pork", "oz", 30, "Protein"], ["Shrimp", "oz", 75, "Protein"],
      ["Black beans", "oz", 5, "Dry goods"], ["Cilantro-lime rice", "oz", 4, "Dry goods"], ["Tortilla chips", "oz", 7, "Dry goods"],
      ["Churro dough", "each", 18, "Dry goods"], ["Horchata base", "oz", 6, "Dry goods"],
      ["Monterey jack", "oz", 22, "Dairy"], ["Cotija", "oz", 38, "Dairy"], ["Sour cream", "oz", 12, "Dairy"],
      ["Avocado", "each", 95, "Produce"], ["Pico de gallo", "oz", 14, "Produce"], ["Onion & cilantro", "oz", 9, "Produce"],
      ["Lime", "each", 12, "Produce"], ["Salsa roja", "oz", 8, "Produce"], ["Pineapple", "oz", 10, "Produce"],
      ["Sweet corn", "oz", 6, "Produce"], ["Agua fresca base", "oz", 5, "Produce"],
      ["Cup & lid", "each", 14, "Packaging"], ["To-go container", "each", 28, "Packaging"], ["Foil wrap", "each", 6, "Packaging"],
    ],
    suppliers: [["Valley Fresh Produce", "Produce"], ["Bay Meats Co.", "Protein"], ["Golden State Dairy", "Dairy"], ["Sysco Bay Area", "Dry goods"], ["EcoPack Supply", "Packaging"]],
    menu: [
      { name: "Carne Asada Tacos (3)", category: "Tacos", price: 1350, weight: 14, desc: "Grilled steak, onion & cilantro, salsa roja, lime.", recipe: [["Corn tortilla", 6], ["Carne asada", 4.5], ["Onion & cilantro", 2], ["Lime", 1], ["Salsa roja", 2], ["To-go container", 1]], prep: "Double-stack tortillas. Sear asada to order, rest 2 min, chop. 1.5 oz per taco." },
      { name: "Al Pastor Tacos (3)", category: "Tacos", price: 1250, weight: 12, desc: "Adobo-marinated pork, charred pineapple.", recipe: [["Corn tortilla", 6], ["Al pastor pork", 4.5], ["Pineapple", 1.5], ["Onion & cilantro", 2], ["Salsa roja", 2], ["To-go container", 1]], prep: "Shave pastor off trompo. Char pineapple on flat-top 30s." },
      { name: "Baja Shrimp Tacos (3)", category: "Tacos", price: 1450, weight: 7, desc: "Crispy shrimp, pico, cotija, chipotle crema.", recipe: [["Corn tortilla", 6], ["Shrimp", 4], ["Cotija", 1], ["Pico de gallo", 1.5], ["To-go container", 1]], prep: "Fry shrimp 2.5 min at 350°F. Hold max 5 min." },
      { name: "Chicken Tinga Tacos (3)", category: "Tacos", price: 1150, weight: 9, desc: "Chipotle-braised chicken, crema, pico.", recipe: [["Corn tortilla", 6], ["Chicken thigh", 4.5], ["Sour cream", 1], ["Pico de gallo", 1.5], ["To-go container", 1]], prep: "Tinga braised in morning batch; hold at 165°F." },
      { name: "Carne Asada Burrito", category: "Burritos & Bowls", price: 1425, weight: 13, desc: "Steak, rice, beans, jack, pico, sour cream.", recipe: [["Flour tortilla 12in", 1], ["Carne asada", 5], ["Cilantro-lime rice", 4], ["Black beans", 3], ["Monterey jack", 1.5], ["Pico de gallo", 2], ["Sour cream", 1], ["Foil wrap", 1]], prep: "Steam tortilla 10s. Build: rice, beans, protein, cheese, pico, crema. Tight roll." },
      { name: "Chicken Burrito", category: "Burritos & Bowls", price: 1225, weight: 12, desc: "Grilled chicken, rice, beans, jack, pico.", recipe: [["Flour tortilla 12in", 1], ["Chicken thigh", 5], ["Cilantro-lime rice", 4], ["Black beans", 3], ["Monterey jack", 1.5], ["Pico de gallo", 2], ["Sour cream", 1], ["Foil wrap", 1]], prep: "Same build as asada burrito." },
      { name: "Burrito Bowl", category: "Burritos & Bowls", price: 1325, weight: 11, desc: "Chicken, rice, beans, pico, half avocado.", recipe: [["Chicken thigh", 5], ["Cilantro-lime rice", 5], ["Black beans", 4], ["Pico de gallo", 2], ["Avocado", 0.5], ["Monterey jack", 1], ["To-go container", 1]], prep: "Fan avocado on top. Rice left, beans right." },
      { name: "Veggie Bowl", category: "Burritos & Bowls", price: 1175, weight: 5, desc: "Rice, beans, whole avocado, pico, cotija.", recipe: [["Cilantro-lime rice", 5], ["Black beans", 5], ["Avocado", 1], ["Pico de gallo", 3], ["Cotija", 1], ["To-go container", 1]], prep: "Whole avocado, sliced." },
      { name: "Chips & Guacamole", category: "Sides", price: 650, weight: 10, desc: "House chips, fresh guac.", recipe: [["Tortilla chips", 4], ["Avocado", 1.5], ["Pico de gallo", 1], ["Lime", 0.5], ["To-go container", 1]], prep: "Guac batches every 2 hrs max. Lime on top to slow browning." },
      { name: "Chips & Salsa", category: "Sides", price: 375, weight: 8, desc: "House chips, salsa roja.", recipe: [["Tortilla chips", 4], ["Salsa roja", 3], ["To-go container", 1]], prep: "Chips fried fresh hourly." },
      { name: "Elote Cup", category: "Sides", price: 525, weight: 6, desc: "Street corn, cotija, crema, chili.", recipe: [["Sweet corn", 6], ["Cotija", 1], ["Sour cream", 1], ["Cup & lid", 1]], prep: "Char corn, toss with crema, top cotija + chili." },
      { name: "Horchata", category: "Drinks", price: 425, weight: 9, desc: "Cinnamon rice milk.", recipe: [["Horchata base", 16], ["Cup & lid", 1]], prep: "Stir dispenser every 30 min." },
      { name: "Agua Fresca", category: "Drinks", price: 395, weight: 8, desc: "Seasonal fruit — watermelon or jamaica.", recipe: [["Agua fresca base", 16], ["Cup & lid", 1]], prep: "Batch daily; discard at close." },
      { name: "Churros (3)", category: "Desserts", price: 550, weight: 5, desc: "Cinnamon sugar, chocolate dip.", recipe: [["Churro dough", 3], ["To-go container", 1]], prep: "Fry 3 min, toss in cinnamon sugar immediately." },
    ],
    dayparts: [["lunch", 40], ["afternoon", 12], ["dinner", 38], ["late", 10]],
    avgRate: 2250,
  },
  {
    tenant: { name: "Green Bowl", slug: "green-bowl", cuisine: "Salads & grain bowls", accent: "#16a34a", taxRate: 0.08625 },
    corporate: ["Hannah Kim", "Director of Operations"],
    locations: [
      { name: "Valencia", address: "500 Valencia St, San Francisco, CA 94110", city: "San Francisco", lat: 37.7647, lng: -122.4217, opened: "2020-08-15", gm: "Jordan Lee", baseOrders: 190, weekendFactor: 1.1, rating: 4.4, variance: 0.03, rent: 15500 },
      { name: "FiDi", address: "101 California St, San Francisco, CA 94111", city: "San Francisco", lat: 37.7929, lng: -122.398, opened: "2018-03-10", gm: "Arjun Patel", baseOrders: 235, weekendFactor: 0.45, rating: 4.15, variance: 0.035, rent: 19000 },
      { name: "Hayes Valley", address: "400 Hayes St, San Francisco, CA 94102", city: "San Francisco", lat: 37.7768, lng: -122.4245, opened: "2022-11-05", gm: "Elena Rossi", baseOrders: 170, weekendFactor: 1.15, rating: 4.55, variance: 0.025, rent: 14000 },
    ],
    ingredients: [
      ["Kale", "oz", 12, "Produce"], ["Romaine", "oz", 8, "Produce"], ["Spring mix", "oz", 18, "Produce"], ["Avocado", "each", 95, "Produce"],
      ["Cherry tomatoes", "oz", 16, "Produce"], ["Cucumber", "oz", 7, "Produce"], ["Roasted sweet potato", "oz", 9, "Produce"], ["Lemon", "each", 15, "Produce"],
      ["Cold-pressed juice base", "oz", 22, "Produce"],
      ["Grilled chicken", "oz", 38, "Protein"], ["Salmon", "oz", 95, "Protein"], ["Tofu", "oz", 12, "Protein"], ["Falafel", "each", 22, "Protein"],
      ["Feta", "oz", 34, "Dairy"], ["Parmesan", "oz", 45, "Dairy"], ["Caesar dressing", "oz", 18, "Dairy"],
      ["Quinoa", "oz", 9, "Dry goods"], ["Brown rice", "oz", 4, "Dry goods"], ["Chickpeas", "oz", 6, "Dry goods"], ["Hummus", "oz", 14, "Dry goods"],
      ["Tahini dressing", "oz", 20, "Dry goods"], ["Whole wheat wrap", "each", 30, "Dry goods"], ["Pita", "each", 25, "Dry goods"], ["Kombucha", "each", 140, "Dry goods"],
      ["Bowl container", "each", 32, "Packaging"], ["Cup & lid", "each", 14, "Packaging"],
    ],
    suppliers: [["Greenleaf Farms", "Produce"], ["Pacific Protein", "Protein"], ["Clover Dairy", "Dairy"], ["Rainbow Wholesale", "Dry goods"], ["EcoPack Supply", "Packaging"]],
    menu: [
      { name: "Harvest Bowl", category: "Signature Bowls", price: 1595, weight: 15, desc: "Kale, quinoa, chicken, sweet potato, feta, tahini.", recipe: [["Kale", 2], ["Quinoa", 3], ["Grilled chicken", 4], ["Roasted sweet potato", 3], ["Feta", 1], ["Tahini dressing", 1.5], ["Bowl container", 1]], prep: "Massage kale with dressing first. Warm components on the left." },
      { name: "Salmon Power Bowl", category: "Signature Bowls", price: 1895, weight: 9, desc: "Brown rice, roasted salmon, avocado, cucumber.", recipe: [["Brown rice", 4], ["Salmon", 4.5], ["Avocado", 0.5], ["Cucumber", 2], ["Spring mix", 1], ["Tahini dressing", 1.5], ["Bowl container", 1]], prep: "Salmon portioned at 4.5 oz raw. Roast 425°F 9 min." },
      { name: "Mediterranean Bowl", category: "Signature Bowls", price: 1450, weight: 11, desc: "Quinoa, falafel, hummus, tomatoes, feta.", recipe: [["Quinoa", 3], ["Falafel", 4], ["Hummus", 2], ["Cherry tomatoes", 2], ["Cucumber", 2], ["Feta", 1], ["Bowl container", 1]], prep: "Fry falafel to order, 3 min." },
      { name: "Spicy Tofu Bowl", category: "Signature Bowls", price: 1395, weight: 6, desc: "Brown rice, crispy tofu, kale, sweet potato.", recipe: [["Brown rice", 5], ["Tofu", 5], ["Kale", 2], ["Roasted sweet potato", 3], ["Tahini dressing", 1.5], ["Bowl container", 1]], prep: "Press tofu overnight. Sear in batches." },
      { name: "Kale Caesar", category: "Salads", price: 1350, weight: 12, desc: "Kale, romaine, parmesan, chicken, lemon.", recipe: [["Kale", 3], ["Romaine", 2], ["Parmesan", 1], ["Caesar dressing", 2], ["Grilled chicken", 3], ["Lemon", 0.5], ["Bowl container", 1]], prep: "Dress and toss in steel bowl, not in container." },
      { name: "Avocado Cobb", category: "Salads", price: 1550, weight: 8, desc: "Romaine, chicken, whole avocado, tomatoes, feta.", recipe: [["Romaine", 3], ["Grilled chicken", 4], ["Avocado", 1], ["Cherry tomatoes", 2], ["Feta", 1], ["Tahini dressing", 1.5], ["Bowl container", 1]], prep: "Rows, not tossed. Dressing on side." },
      { name: "Greek Salad", category: "Salads", price: 1295, weight: 6, desc: "Romaine, cucumber, tomatoes, feta, chickpeas.", recipe: [["Romaine", 3], ["Cucumber", 2], ["Cherry tomatoes", 2], ["Feta", 1.5], ["Chickpeas", 2], ["Lemon", 0.5], ["Bowl container", 1]], prep: "Lemon-oregano vinaigrette." },
      { name: "Chicken Caesar Wrap", category: "Wraps", price: 1250, weight: 9, desc: "Chicken, romaine, parmesan, caesar.", recipe: [["Whole wheat wrap", 1], ["Grilled chicken", 4], ["Romaine", 2], ["Parmesan", 1], ["Caesar dressing", 1.5]], prep: "Press 20s, cut on bias." },
      { name: "Falafel Wrap", category: "Wraps", price: 1150, weight: 6, desc: "Falafel, hummus, cucumber, tomato.", recipe: [["Whole wheat wrap", 1], ["Falafel", 4], ["Hummus", 2], ["Cucumber", 1], ["Cherry tomatoes", 1]], prep: "Smear hummus edge to edge." },
      { name: "Hummus & Pita", category: "Sides", price: 650, weight: 6, desc: "House hummus, warm pita, cucumber.", recipe: [["Hummus", 4], ["Pita", 1], ["Cucumber", 1], ["Bowl container", 1]], prep: "Warm pita 15s." },
      { name: "Roasted Sweet Potatoes", category: "Sides", price: 550, weight: 5, desc: "Tahini drizzle.", recipe: [["Roasted sweet potato", 6], ["Tahini dressing", 1], ["Bowl container", 1]], prep: "Roast 425°F 25 min in AM batch." },
      { name: "Green Juice", category: "Drinks", price: 750, weight: 7, desc: "Kale, cucumber, apple, lemon, ginger.", recipe: [["Cold-pressed juice base", 12], ["Cup & lid", 1]], prep: "Shelf life 48h. FIFO." },
      { name: "Kombucha", category: "Drinks", price: 550, weight: 5, desc: "Local ginger-lemon kombucha.", recipe: [["Kombucha", 1]], prep: "Serve chilled." },
      { name: "Lemonade", category: "Drinks", price: 425, weight: 6, desc: "Fresh-squeezed.", recipe: [["Lemon", 2], ["Cup & lid", 1]], prep: "Squeeze to order in rush; batch in AM." },
    ],
    dayparts: [["lunch", 55], ["afternoon", 15], ["dinner", 28], ["late", 2]],
    avgRate: 2500,
  },
];

const FIRST = ["Alex", "Maria", "James", "Linda", "Chris", "Nina", "Kevin", "Grace", "Omar", "Rachel", "Tyler", "Aisha", "Ben", "Carmen", "Derek", "Emily", "Felix", "Hana", "Ivan", "Julia", "Kai", "Leo", "Maya", "Noah", "Olivia", "Paul", "Quinn", "Rosa", "Sam", "Tina", "Victor", "Wendy"];
const LAST = "ABCDEFGHJKLMNOPRSTVW".split("");

const DOW = [1.05, 0.85, 0.88, 0.95, 1.0, 1.2, 1.25]; // Sun..Sat
const HOURS: Record<string, [number, number]> = { breakfast: [8, 10.5], lunch: [11, 14], afternoon: [14, 17], dinner: [17, 20.5], late: [20.5, 22] };

// Review templates
const POS_T = [
  "The {item} was fantastic — fresh and generous portions. Staff were super friendly.",
  "Quick service even at the lunch rush. {item} is my go-to.",
  "Clean spot, great vibe. Loved the {item}.",
  "Consistently good. The {item} never disappoints.",
  "Ordered on DoorDash and it arrived hot. {item} was perfect.",
  "Best {item} in the area, hands down. Will be back.",
];
const MID_T = [
  "{item} was decent but a little pricey for the size.",
  "Food was fine, wait was longer than expected for a weekday.",
  "Good {item}, but the dining area could have been cleaner.",
  "Solid but not memorable. {item} needed more seasoning.",
];
const NEG_T = [
  "Waited 25 minutes for a {item}. Only two people working the line.",
  "My order was wrong — got a {item} I didn't ask for and nobody apologized.",
  "Tables were dirty and the trash was overflowing. {item} was cold.",
  "Used to love this place. Lately the {item} is sloppy and service is slow.",
  "Online order said ready but sat on the counter for 15 min. {item} was soggy.",
  "Rude cashier, missing items in my bag. Disappointed.",
];
const REPLY_T = [
  "Thank you so much, {name}! We'll pass this along to the team. — {gm}, GM",
  "Hi {name}, thanks for the kind words. See you next time! — {gm}",
  "{name}, we're sorry we missed the mark. Please email us so we can make it right. — {gm}, GM",
  "Thanks for the honest feedback, {name}. We've shared this with our shift leads. — {gm}",
];

async function main() {
  console.time("seed");
  await sql`TRUNCATE tenants, locations, users, menu_items, ingredients, recipes, recipe_ingredients, suppliers,
    purchase_orders, purchase_order_lines, reviews, orders, order_items, daily_location_sales, employees, shifts,
    operating_expenses RESTART IDENTITY CASCADE`;

  let orderId = 0, orderItemId = 0;

  for (const brand of BRANDS) {
    const [tenant] = await sql`insert into tenants (name, slug, cuisine, accent_color)
      values (${brand.tenant.name}, ${brand.tenant.slug}, ${brand.tenant.cuisine}, ${brand.tenant.accent}) returning id`;
    const tenantId = tenant.id as number;
    const slugDomain = brand.tenant.slug.replace("-", "") + ".com";

    // corporate user
    await sql`insert into users (tenant_id, name, email, title, role)
      values (${tenantId}, ${brand.corporate[0]}, ${brand.corporate[0].split(" ")[0].toLowerCase() + "@" + slugDomain}, ${brand.corporate[1]}, 'corporate')`;

    // ingredients
    const ingByName = new Map<string, { id: number; cost: number; category: string }>();
    // Bulk inserts throughout: one round trip per table instead of one per row (matters on a remote database).
    const ingRows = await sql`insert into ingredients ${sql(brand.ingredients.map(([name, unit, cost, category]) => (
      { tenant_id: tenantId, name, unit, cost_per_unit_cents: cost, supplier_category: category })) as never)} returning id`;
    brand.ingredients.forEach(([name, , cost, category], i) => ingByName.set(name, { id: ingRows[i].id, cost, category }));
    // suppliers
    const supplierByCat = new Map<string, number>();
    for (const [name, cat] of brand.suppliers) {
      const [r] = await sql`insert into suppliers (tenant_id, name, category) values (${tenantId}, ${name}, ${cat}) returning id`;
      supplierByCat.set(cat, r.id);
    }
    // menu + recipes
    const menu: { id: number; price: number; weight: number; recipe: [number, number][]; plateCost: number; name: string }[] = [];
    const miRows = await sql`insert into menu_items ${sql(brand.menu.map((it) => (
      { tenant_id: tenantId, name: it.name, category: it.category, description: it.desc, price_cents: it.price })) as never)} returning id`;
    const rcRows = await sql`insert into recipes ${sql(brand.menu.map((it, i) => (
      { tenant_id: tenantId, menu_item_id: miRows[i].id, prep_notes: it.prep })) as never)} returning id`;
    const riRows: Record<string, unknown>[] = [];
    brand.menu.forEach((it, i) => {
      const recipe: [number, number][] = [];
      let plateCost = 0;
      for (const [ingName, qty] of it.recipe) {
        const ing = ingByName.get(ingName);
        if (!ing) throw new Error(`Unknown ingredient ${ingName}`);
        riRows.push({ tenant_id: tenantId, recipe_id: rcRows[i].id, ingredient_id: ing.id, quantity: qty });
        recipe.push([ing.id, qty]);
        plateCost += ing.cost * qty;
      }
      menu.push({ id: miRows[i].id, price: it.price, weight: it.weight, recipe, plateCost, name: it.name });
    });
    await sql`insert into recipe_ingredients ${sql(riRows as never)}`;
    const itemWeights = menu.map((m) => [m, m.weight] as [typeof m, number]);
    const ingCost = new Map([...ingByName.values()].map((v) => [v.id, v] as const));

    for (const loc of brand.locations) {
      const isDowntown = loc.name === "Downtown SJ";
      const [l] = await sql`insert into locations (tenant_id, name, address, city, lat, lng, opened_at)
        values (${tenantId}, ${loc.name}, ${loc.address}, ${loc.city}, ${loc.lat}, ${loc.lng}, ${loc.opened}) returning id`;
      const locationId = l.id as number;
      const gmFirst = loc.gm.split(" ")[0];
      const [gm] = await sql`insert into users (tenant_id, name, email, title, role, location_id)
        values (${tenantId}, ${loc.gm}, ${gmFirst.toLowerCase() + "." + loc.name.toLowerCase().replace(/\s+/g, "") + "@" + slugDomain},
        ${"General Manager, " + loc.name}, 'gm', ${locationId}) returning id`;

      // employees
      const sfBump = loc.city === "San Francisco" ? 1.15 : 1;
      const staffPlan: [string, number, number][] = [["Shift Lead", 2, 2650], ["Line Cook", 6, 2350], ["Prep Cook", 2, 2150], ["Cashier", 5, 1950], ["Dishwasher", 1, 1900]];
      const empRows: { tenant_id: number; location_id: number; name: string; role: string; hourly_rate_cents: number }[] = [];
      for (const [role, n, rate] of staffPlan) {
        for (let i = 0; i < n; i++) {
          const r = Math.round(rate * sfBump + int(-50, 75));
          empRows.push({ tenant_id: tenantId, location_id: locationId, name: pick(FIRST) + " " + pick(LAST) + ".", role, hourly_rate_cents: r });
        }
      }
      const empIds = await sql`insert into employees ${sql(empRows as never)} returning id`;
      const staff: { id: number; rate: number }[] = empRows.map((e, i) => ({ id: empIds[i].id, rate: e.hourly_rate_cents }));

      // ── POS orders + labor, day by day ───────────────────────────────────
      const orderRows: Record<string, unknown>[] = [];
      const itemRows: Record<string, unknown>[] = [];
      const shiftRows: Record<string, unknown>[] = [];
      const weeklyUsage = new Map<string, Map<number, number>>(); // weekStart -> ingredientId -> qty

      for (let d = 0; d < DAYS; d++) {
        const date = addDays(START, d);
        const day = ymd(date);
        const dow = date.getUTCDay();
        const weekendish = dow === 0 || dow === 6;
        let mult = DOW[dow] * (weekendish ? loc.weekendFactor / 1.15 : 1);
        if (loc.weekendFactor < 0.6 && weekendish) mult = loc.weekendFactor; // FiDi weekends
        const growth = 1 + 0.06 * (d / DAYS);
        const daysToEnd = DAYS - d;
        const decline = isDowntown && daysToEnd < 60 ? 1 - 0.2 * ((60 - daysToEnd) / 60) : 1;
        const expected = loc.baseOrders * mult * growth;
        const nOrders = Math.max(20, Math.round(expected * decline * between(0.92, 1.08)));

        const weekStart = ymd(addDays(date, -((dow + 6) % 7))); // Monday
        if (!weeklyUsage.has(weekStart)) weeklyUsage.set(weekStart, new Map());
        const usage = weeklyUsage.get(weekStart)!;

        let dayNet = 0;
        for (let o = 0; o < nOrders; o++) {
          const daypart = weighted(brand.dayparts as [string, number][]);
          const [h0, h1] = HOURS[daypart];
          const hour = between(h0, h1);
          const opened = laTs(day, hour, (hour % 1) * 60);
          const deliveryBoost = daypart === "dinner" && !weekendish ? 1.4 : 1;
          const channel = weighted([["dine_in", 45], ["takeout", 25], ["doordash", 18 * deliveryBoost], ["ubereats", 12 * deliveryBoost]] as [string, number][]);
          const guests = channel === "dine_in" ? weighted([[1, 45], [2, 35], [3, 12], [4, 8]] as [number, number][]) : weighted([[1, 60], [2, 30], [3, 10]] as [number, number][]);
          const nLines = Math.min(5, Math.max(1, guests + int(-1, 1)));
          const status = rand() < 0.006 ? "voided" : rand() < 0.004 ? "refunded" : "closed";
          orderId++;
          let subtotal = 0;
          for (let li = 0; li < nLines; li++) {
            const m = weighted(itemWeights);
            const qty = rand() < 0.88 ? 1 : 2;
            const isComp = rand() < 0.004;
            orderItemId++;
            itemRows.push({ id: orderItemId, tenant_id: tenantId, location_id: locationId, order_id: orderId, menu_item_id: m.id, quantity: qty, unit_price_cents: m.price, is_comp: isComp, is_void: status === "voided" });
            if (!isComp && status !== "voided") subtotal += m.price * qty;
            if (status !== "voided") for (const [ingId, q] of m.recipe) usage.set(ingId, (usage.get(ingId) ?? 0) + q * qty);
          }
          const discount = rand() < 0.05 ? Math.round(subtotal * pick([0.1, 0.15, 0.2])) : 0;
          const net = subtotal - discount;
          const tax = Math.round(net * brand.tenant.taxRate);
          const tip = channel === "dine_in" ? Math.round(net * between(0.1, 0.18)) : channel === "takeout" ? Math.round(net * between(0, 0.08)) : 0;
          const payment = channel === "doordash" || channel === "ubereats" ? "third_party" : rand() < 0.12 ? "cash" : "card";
          orderRows.push({
            id: orderId, tenant_id: tenantId, location_id: locationId, opened_at: opened,
            closed_at: new Date(opened.getTime() + int(4, 30) * 60000), channel, daypart, guest_count: guests,
            subtotal_cents: subtotal, discount_cents: discount, tax_cents: tax, tip_cents: tip, total_cents: net + tax + tip,
            payment_method: payment, status,
          });
          if (status === "closed") dayNet += net;
        }

        // Labor: scheduled off expected (pre-decline) volume → Downtown labor % rises as sales slip
        const scheduledSales = expected * (brand.avgRate * 1.0) * (isDowntown ? 1 : decline);
        const splh = 8300 * between(0.95, 1.05); // $83 sales per labor hour
        let hours = Math.max(30, scheduledSales / splh);
        let si = int(0, staff.length - 1);
        while (hours > 0) {
          const len = Math.min(hours, pick([5, 6, 6.5, 7, 8]));
          const emp = staff[si++ % staff.length];
          const start = pick([9, 10, 10.5, 11, 15, 16, 16.5]);
          const clockIn = laTs(day, start, (start % 1) * 60);
          shiftRows.push({ tenant_id: tenantId, location_id: locationId, employee_id: emp.id, clock_in: clockIn,
            clock_out: new Date(clockIn.getTime() + len * 3600000), labor_cost_cents: Math.round(emp.rate * len) });
          hours -= len;
        }
        void dayNet;
      }

      for (let i = 0; i < orderRows.length; i += 4000) await sql`insert into orders ${sql(orderRows.slice(i, i + 4000) as never)}`;
      for (let i = 0; i < itemRows.length; i += 6000) await sql`insert into order_items ${sql(itemRows.slice(i, i + 6000) as never)}`;
      for (let i = 0; i < shiftRows.length; i += 4000) await sql`insert into shifts ${sql(shiftRows.slice(i, i + 4000) as never)}`;

      // ── Purchases: weekly per supplier, quantities from actual usage × (1 + waste variance) ──
      const weeks = [...weeklyUsage.keys()].sort();
      const lastWeek = weeks[weeks.length - 1];
      // add next week's orders (placed this week, based on last full week usage)
      const upcomingWeek = ymd(addDays(new Date(lastWeek + "T00:00:00Z"), 7));
      weeklyUsage.set(upcomingWeek, weeklyUsage.get(weeks[weeks.length - 2])!);
      const poRows: Record<string, unknown>[] = [];
      const poLines: { ingredient_id: number; quantity: number; unit_cost_cents: number }[][] = [];
      for (const wk of [...weeks, upcomingWeek]) {
        const wkIdx = weeks.indexOf(wk);
        const weeksFromEnd = wkIdx === -1 ? -1 : weeks.length - 1 - wkIdx;
        const variance = loc.variance + (isDowntown && weeksFromEnd >= 0 && weeksFromEnd < 9 ? 0.06 * ((9 - weeksFromEnd) / 9) : 0) + (isDowntown && weeksFromEnd === -1 ? 0.06 : 0);
        const usage = weeklyUsage.get(wk)!;
        const byCat = new Map<string, [number, number][]>();
        for (const [ingId, qty] of usage) {
          const cat = ingCost.get(ingId)!.category;
          if (!byCat.has(cat)) byCat.set(cat, []);
          byCat.get(cat)!.push([ingId, qty]);
        }
        const monday = new Date(wk + "T00:00:00Z");
        for (const [cat, lines] of byCat) {
          const orderedDay = ymd(addDays(monday, -int(2, 3)));
          const expectedDay = ymd(addDays(monday, cat === "Produce" ? 0 : 1));
          const orderedAt = laTs(orderedDay, 15, int(0, 59));
          const expectedAt = laTs(expectedDay, 7, 30);
          let status: "draft" | "ordered" | "received" = "received";
          if (wk === upcomingWeek) status = cat === "Packaging" ? "draft" : "ordered";
          else if (wk === lastWeek && (cat === "Dairy" || cat === "Packaging")) status = "ordered"; // late deliveries
          const lineRows = lines.map(([ingId, qty]) => {
            const base = ingCost.get(ingId)!.cost;
            return { ingredient_id: ingId, quantity: Math.round(qty * (1 + variance + between(-0.01, 0.015)) * 10) / 10, unit_cost_cents: Math.round(base * between(0.97, 1.04) * 100) / 100 };
          });
          const total = Math.round(lineRows.reduce((s, r) => s + r.quantity * r.unit_cost_cents, 0));
          poRows.push({ tenant_id: tenantId, location_id: locationId, supplier_id: supplierByCat.get(cat)!, ordered_at: orderedAt, expected_at: expectedAt,
            received_at: status === "received" ? new Date(expectedAt.getTime() + int(0, 180) * 60000) : null, status, total_cents: total });
          poLines.push(lineRows);
        }
      }
      const poIds = await sql`insert into purchase_orders ${sql(poRows as never)} returning id`;
      const allLines = poLines.flatMap((lines, i) => lines.map((r) => ({ ...r, tenant_id: tenantId, purchase_order_id: poIds[i].id })));
      for (let i = 0; i < allLines.length; i += 4000) await sql`insert into purchase_order_lines ${sql(allLines.slice(i, i + 4000) as never)}`;

      // ── Reviews ─────────────────────────────────────────────────────────
      const reviewRows: Record<string, unknown>[] = [];
      for (let d = 0; d < DAYS; d++) {
        if (rand() > 0.85) continue;
        const day = ymd(addDays(START, d));
        const daysToEnd = DAYS - d;
        let mean = loc.rating;
        if (isDowntown && daysToEnd < 60) mean = loc.rating - 1.4 * Math.min(1, (60 - daysToEnd) / 45);
        const rating = Math.max(1, Math.min(5, Math.round(normal(mean + 0.15, 0.75))));
        const item = pick(brand.menu).name.replace(/ \(\d\)/, "");
        const tmpl = rating >= 4 ? pick(POS_T) : rating === 3 ? pick(MID_T) : pick(NEG_T);
        const author = pick(FIRST) + " " + pick(LAST) + ".";
        const createdAt = laTs(day, between(11, 22), int(0, 59));
        const replyRate = isDowntown && daysToEnd < 60 ? 0.25 : daysToEnd < 10 ? 0.3 : 0.72;
        const replied = rand() < replyRate;
        const replyT = rating >= 4 ? REPLY_T[int(0, 1)] : REPLY_T[int(2, 3)];
        reviewRows.push({
          tenant_id: tenantId, location_id: locationId, source: weighted([["google", 60], ["yelp", 30], ["internal", 10]] as [string, number][]),
          rating, author, body: tmpl.replace("{item}", item), created_at: createdAt,
          reply: replied ? replyT.replace("{name}", author.split(" ")[0]).replace("{gm}", gmFirst) : null,
          replied_at: replied ? new Date(createdAt.getTime() + int(2, 48) * 3600000) : null,
          replied_by: replied ? gm.id : null,
        });
      }
      await sql`insert into reviews ${sql(reviewRows as never)}`;

      // ── Operating expenses (monthly) ────────────────────────────────────
      const months = ["2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"];
      const opex: Record<string, unknown>[] = [];
      for (const month of months) {
        const summer = month >= "2026-07-01" && month <= "2026-09-01";
        opex.push(
          { category: "Rent", amount_cents: loc.rent * 100 },
          { category: "Management salaries", amount_cents: 7500 * 100 },
          { category: "Utilities", amount_cents: Math.round(between(2600, 3600) * (summer ? 1.12 : 1)) * 100 },
          { category: "Marketing", amount_cents: Math.round(between(900, 2200)) * 100 },
          { category: "Repairs & maintenance", amount_cents: Math.round(between(400, 1600)) * 100 },
          { category: "Software & POS fees", amount_cents: 650 * 100 },
          { category: "Insurance", amount_cents: 950 * 100 },
        );
        for (const o of opex.slice(-7)) Object.assign(o, { tenant_id: tenantId, location_id: locationId, month });
      }
      await sql`insert into operating_expenses ${sql(opex as never)}`;
      console.log(`  ${brand.tenant.name} · ${loc.name}: ${orderRows.length} orders, ${shiftRows.length} shifts, ${reviewRows.length} reviews`);
    }
  }

  // reset sequences after explicit ids
  await sql`select setval('orders_id_seq', (select max(id) from orders))`;
  await sql`select setval('order_items_id_seq', (select max(id) from order_items))`;

  // ── Daily rollup (incl. theoretical food cost from recipes) ─────────────
  await sql`
    with plate as (
      select r.menu_item_id, sum(ri.quantity * i.cost_per_unit_cents) / max(r.yield_portions) as cost
      from recipes r join recipe_ingredients ri on ri.recipe_id = r.id join ingredients i on i.id = ri.ingredient_id
      group by r.menu_item_id
    ),
    o as (
      select (opened_at at time zone 'America/Los_Angeles')::date as d, *
      from orders where status = 'closed'
    ),
    base as (
      select tenant_id, location_id, d, sum(subtotal_cents - discount_cents) as net, count(*) as n, sum(guest_count) as g
      from o group by 1,2,3
    ),
    ch as (
      select tenant_id, location_id, d, jsonb_object_agg(channel, s) as by_channel from (
        select tenant_id, location_id, d, channel, sum(subtotal_cents - discount_cents) s from o group by 1,2,3,4) x group by 1,2,3
    ),
    dp as (
      select tenant_id, location_id, d, jsonb_object_agg(daypart, s) as by_daypart from (
        select tenant_id, location_id, d, daypart, sum(subtotal_cents - discount_cents) s from o group by 1,2,3,4) x group by 1,2,3
    ),
    fc as (
      select o.tenant_id, o.location_id, o.d, sum(oi.quantity * p.cost) as food
      from o join order_items oi on oi.order_id = o.id join plate p on p.menu_item_id = oi.menu_item_id
      group by 1,2,3
    )
    insert into daily_location_sales (tenant_id, location_id, date, net_sales_cents, orders, guests, by_channel, by_daypart, theoretical_food_cost_cents)
    select b.tenant_id, b.location_id, b.d, b.net, b.n, b.g, ch.by_channel, dp.by_daypart, round(fc.food)
    from base b
    join ch using (tenant_id, location_id, d)
    join dp using (tenant_id, location_id, d)
    join fc using (tenant_id, location_id, d)`;

  // Assistant GMs and kitchen managers: same location scope as the GM, but separate roles for app audiences and
  // write rules. Added last (fixed names, no random draws) so existing user ids and generated data stay the same.
  const STAFF = [["Nadia Brooks", "Luis Romero"], ["Tom Becker", "Ana Flores"], ["Priyanka Rao", "Joe Marino"], ["Ethan Cole", "Rosa Diaz"],
    ["Zoe Carter", "Hiro Tanaka"], ["Miles Grant", "Lena Fischer"], ["Ruth Okafor", "Diego Santos"]];
  const allLocs = await sql`select l.id, l.tenant_id, l.name, t.slug from locations l join tenants t on t.id = l.tenant_id order by l.id`;
  for (const [i, l] of allLocs.entries()) {
    const [agm, km] = STAFF[i % STAFF.length];
    const at = "@" + String(l.slug).replace("-", "") + ".com", tag = String(l.name).toLowerCase().replace(/\s+/g, "");
    await sql`insert into users (tenant_id, name, email, title, role, location_id) values
      (${l.tenant_id}, ${agm}, ${"agm." + tag + at}, ${"Assistant GM, " + l.name}, 'agm', ${l.id}),
      (${l.tenant_id}, ${km}, ${"kitchen." + tag + at}, ${"Kitchen Manager, " + l.name}, 'kitchen_manager', ${l.id})`;
  }

  console.timeEnd("seed");
  await sql.end();
}

main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });
