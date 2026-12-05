/**
 * Checks the app-query safety layer against the real database:
 *   1. the validator refuses everything that isn't a plain read of the catalog
 *   2. the database refuses what slips past (as the app_reader role, read-only)
 *   3. rows are limited to the asking user's tenant and locations, whatever the SQL says
 *   4. parameters are bound as values
 * Run: npx tsx --conditions=react-server scripts/app-queries-test.ts
 */
import "dotenv/config";
import { client as sql } from "../src/db";
import { ctxForUser, type Ctx } from "../src/server/context";
import { validateQuery, type QueryDef } from "../src/server/apps/query-validate";
import { runQuery, checkQuery } from "../src/server/apps/queries";

let pass = 0, fail = 0;
const ok = (name: string, cond: boolean, detail = "") => { if (cond) pass++; else fail++; console.log(`${cond ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`); };
const q = (sqlText: string, params: QueryDef["params"] = []): QueryDef => ({ name: "t", description: "test", sql: sqlText, params });

async function refusedByDb(ctx: Ctx, def: QueryDef, args: Record<string, unknown> = {}) {
  try { await runQuery(ctx, def, args); return null; } catch (e) { return (e as Error).message; }
}

async function main() {
  // ── 1. validator ──────────────────────────────────────────────────────
  const bad: [string, string, QueryDef["params"]?][] = [
    ["write", "delete from reviews"],
    ["write inside a CTE", "with x as (update reviews set rating = 5 returning *) select * from x"],
    ["two statements", "select 1; drop table reviews"],
    ["comment hiding text", "select 1 -- from users"],
    ["block comment", "select /* x */ 1"],
    ["platform table by schema", "select * from public.users"],
    ["platform table by plain name", "select * from users"],
    ["secrets table", "select secret_ciphertext from connections"],
    ["second table in a comma list", "select * from reviews r, connections c"],
    ["system catalog", "select * from pg_roles"],
    ["information_schema", "select * from information_schema.tables"],
    ["change who is asking", "select set_config('app.tenant_id', '2', true), count(*) from reviews"],
    ["change role", "select set_config('role', 'postgres', true)"],
    ["read settings", "select current_setting('app.tenant_id')"],
    ["sleep", "select pg_sleep(10)"],
    ["quoted function name", "select \"pg_sleep\"(10)"],
    ["schema-qualified function", "select pg_catalog.set_config('role', 'postgres', true)"],
    ["read a server file", "select pg_read_file('/etc/passwd')"],
    ["dblink", "select * from dblink('host=x', 'select 1') as t(a int)"],
    ["dollar quoting", "select $$x$$"],
    ["escape string", "select E'\\x41'"],
    ["select into", "select * into junk from reviews"],
    ["undeclared parameter", "select * from reviews where rating >= :min"],
    ["parameter as table", "select * from :tbl", [{ name: "tbl", type: "text" }]],
    ["regclass cast", "select 'users'::regclass"],
    ["recursive", "with recursive r as (select 1 as n union all select n + 1 from r) select * from r"],
    ["not a select", "explain select 1"],
    ["lock rows", "select * from reviews for update"],
  ];
  for (const [name, text, params] of bad) {
    const v = validateQuery({ sql: text, params: params ?? [] });
    // FOR UPDATE is left to the database (read-only transaction); everything else must stop at the validator.
    if (name === "lock rows") continue;
    ok(`validator refuses: ${name}`, !v.ok, v.ok ? "ACCEPTED" : v.errors[0]);
  }
  const good: [string, string, QueryDef["params"]?][] = [
    ["simple", "select id, rating from reviews where rating >= :min order by created_at desc", [{ name: "min", type: "number" }]],
    ["join + group", "select l.name, count(*) as reviews, round(avg(r.rating), 2) as avg_rating from reviews r join locations l on l.id = r.location_id group by l.name"],
    ["cte + window", "with d as (select location_id, date, net_sales_cents from sales_daily where date between :from and :to) select location_id, date, sum(net_sales_cents) over (partition by location_id order by date) as running from d", [{ name: "from", type: "date" }, { name: "to", type: "date" }]],
    ["extract … from", "select extract(dow from created_at) as dow, count(*) as n from reviews group by 1"],
    ["subquery in from", "select t.source, t.n from (select source, count(*) as n from reviews group by source) t where t.n > 0"],
    ["comma list of views", "select r.id, l.name from reviews r, locations l where l.id = r.location_id"],
    ["exists subquery", "select m.name from menu_items m where exists (select 1 from order_items oi where oi.menu_item_id = m.id)"],
    ["optional parameter", "select id from reviews where (:loc is null or location_id = :loc)", [{ name: "loc", type: "location", required: false }]],
    ["jsonb", "select date, (by_channel->>'doordash')::int as doordash_cents from sales_daily"],
  ];
  for (const [name, text, params] of good) {
    const v = validateQuery({ sql: text, params: params ?? [] });
    ok(`validator accepts: ${name}`, v.ok, v.ok ? "" : v.errors.join(" | "));
  }

  // ── 2–4. against the database ─────────────────────────────────────────
  const users = await sql`select u.id, u.role, u.tenant_id, u.location_id from users u order by u.tenant_id, u.id`;
  const corp1 = (await ctxForUser(users.find((u) => u.tenant_id === users[0].tenant_id && u.role === "corporate")!.id))!;
  const gm1 = (await ctxForUser(users.find((u) => u.tenant_id === corp1.tenantId && u.role === "gm")!.id))!;
  const otherTenant = users.find((u) => u.tenant_id !== corp1.tenantId && u.role === "corporate");
  const corp2 = otherTenant ? (await ctxForUser(otherTenant.id))! : null;

  const truth = async (tenantId: number, locs: number[]) => (await sql`select count(*)::int as n from reviews where tenant_id = ${tenantId} and location_id in ${sql(locs)}`)[0].n as number;
  const count = q("select count(*) as n from reviews");
  const nCorp = Number((await runQuery(corp1, count, {}))[0].n), nGm = Number((await runQuery(gm1, count, {}))[0].n);
  ok("corporate sees exactly their tenant's reviews (query has no WHERE)", nCorp === await truth(corp1.tenantId, corp1.locationIds), `${nCorp} rows`);
  ok("a GM sees exactly their own restaurant's reviews (same query)", nGm === await truth(gm1.tenantId, gm1.locationIds) && nGm < nCorp, `${nGm} rows`);
  const locsSeen = (await runQuery(gm1, q("select distinct location_id from orders"), {})).map((r) => r.location_id);
  ok("a GM's orders are all from their restaurant", locsSeen.length === 1 && locsSeen[0] === gm1.locationIds[0], JSON.stringify(locsSeen));
  if (corp2) {
    const n2 = Number((await runQuery(corp2, count, {}))[0].n);
    ok("another tenant gets only its own rows", n2 === await truth(corp2.tenantId, corp2.locationIds), `${n2} rows`);
    const cross = await runQuery(corp1, q("select count(*) as n from reviews where location_id = :loc", [{ name: "loc", type: "number" }]), { loc: corp2.locationIds[0] });
    ok("asking for another tenant's location by number returns nothing", Number(cross[0].n) === 0);
  }
  ok("a GM passing another restaurant as a location parameter is refused", /not available/.test((await refusedByDb(gm1, q("select count(*) as n from reviews where location_id = :loc", [{ name: "loc", type: "location" }]), { loc: corp1.locationIds.find((l) => l !== gm1.locationIds[0]) })) ?? ""));
  const cost = await runQuery(gm1, q("select count(*) as n from ingredients where cost_per_unit_cents is not null"), {});
  ok("ingredient costs are blank for a GM", Number(cost[0].n) === 0);
  ok("recipes are empty for a GM, present for corporate", Number((await runQuery(gm1, q("select count(*) as n from recipes"), {}))[0].n) === 0 && Number((await runQuery(corp1, q("select count(*) as n from recipes"), {}))[0].n) > 0);

  // What the database itself refuses, bypassing the validator on purpose (straight to the reader role).
  const raw = async (text: string) => {
    try {
      await sql.begin(async (tx) => {
        await tx`select set_config('app.tenant_id', ${String(corp1.tenantId)}, true), set_config('search_path', 'app_api', true), set_config('transaction_read_only', 'on', true), set_config('role', 'app_reader', true)`;
        await tx.unsafe(text);
      });
      return null;
    } catch (e) { return (e as Error).message; }
  };
  ok("database refuses a platform table for the reader role", /permission denied/.test((await raw("select * from public.users")) ?? ""));
  ok("database refuses the secrets table", /permission denied/.test((await raw("select * from public.connections")) ?? ""));
  ok("database refuses a write", /read-only|permission denied/.test((await raw("delete from app_api.reviews")) ?? ""));
  ok("database refuses FOR UPDATE", (await raw("select * from app_api.reviews for update")) !== null);
  ok("database refuses creating objects", (await raw("create table app_api.x (a int)")) !== null);

  // Parameters are values: text that looks like SQL is compared as text, not run.
  const inj = await runQuery(corp1, q("select count(*) as n from reviews where author = :a", [{ name: "a", type: "text" }]), { a: "x' or '1'='1" });
  ok("a value containing SQL is treated as text", Number(inj[0].n) === 0);
  ok("a missing required value is refused", /needs a value/.test((await refusedByDb(corp1, q("select id from reviews where rating >= :min", [{ name: "min", type: "number" }]), {})) ?? ""));
  ok("a badly formed date is refused", /must be a date/.test((await refusedByDb(corp1, q("select id from reviews where created_at >= :d", [{ name: "d", type: "date" }]), { d: "yesterday" })) ?? ""));
  ok("an unknown parameter is refused", /no parameter/.test((await refusedByDb(corp1, count, { extra: 1 })) ?? ""));

  // Build-time check: plan, cost and a trial run.
  const [{ as_of }] = await sql`select max(date)::text as as_of from daily_location_sales`;
  const c1 = await checkQuery(corp1, { name: "weekly_hours", description: "Hours per employee per week", params: [{ name: "from", type: "date" }, { name: "to", type: "date" }],
    sql: "select e.name, date_trunc('week', s.clock_in)::date as week, round(sum(extract(epoch from s.clock_out - s.clock_in)) / 3600, 1) as hours from shifts s join employees e on e.id = s.employee_id where s.clock_in >= :from and s.clock_in < :to + 1 group by 1, 2 order by 2, 1" }, as_of);
  ok("build-time check passes a real query and returns sample rows", c1.ok && c1.rowCount > 0, c1.ok ? `${c1.rowCount} rows, cost ${c1.cost}, e.g. ${JSON.stringify(c1.sampleRows[0])}` : c1.errors.join(" | "));
  const c2 = await checkQuery(corp1, q("select nope from reviews"), as_of);
  ok("build-time check reports an unknown column", !c2.ok && /nope/.test(c2.errors[0]), c2.ok ? "" : c2.errors[0]);
  const c3 = await checkQuery(corp1, q("select count(*) as n from order_items a cross join order_items b"), as_of);
  ok("build-time check refuses a query that is too heavy", !c3.ok && /too heavy/.test(c3.errors[0]), c3.ok ? `cost ${c3.cost}` : "");
  const c4 = await checkQuery(corp1, q("select count(*) from reviews group by location_id, rating having count(*) > 0 union all select 1"), as_of);
  ok("build-time check asks for named columns", c4.ok === false || c4.columns.every((n) => n !== "?column?"), c4.ok ? c4.columns.join(",") : c4.errors[0]);

  const c5 = await checkQuery(corp1, q("select id, rating from reviews where source = :src", [{ name: "src", type: "text" }]), as_of);
  ok("build-time check can try a query with a required text parameter", c5.ok, c5.ok ? "" : c5.errors[0]);

  // Approval: a query added or changed after the builder approved the plan goes back to the builder.
  const { widens } = await import("../src/server/agent/tools");
  const { parseManifest } = await import("../src/server/apps/manifest");
  const plan = (queries: unknown[]) => parseManifest({ name: "Approval test", icon: "Clock", type: "report", open: "direct", summary: "Reviews per week for each restaurant.",
    about: { uses: ["Reviews"], youChoose: ["Nothing"], youGet: ["A table"] }, roles: { corporate: "See every restaurant.", gm: "See your own restaurant." },
    data: [], collections: [], settings: [], inputs: [], connections: [], ai: false, aiOutputs: [], queries });
  const q1 = { name: "by_rating", description: "Reviews per rating", sql: "select rating, count(*) as n from reviews group by rating", params: [] };
  const approved = plan([q1]);
  ok("the same queries need no new approval", !widens(approved, plan([q1])));
  ok("a new query needs approval again", widens(approved, plan([q1, { ...q1, name: "hours", description: "Hours per employee", sql: "select employee_id, count(*) as shifts from shifts group by employee_id" }])));
  ok("changed SQL under an approved name needs approval again", widens(approved, plan([{ ...q1, sql: "select employee_id as rating, count(*) as n from shifts group by employee_id" }])));
  ok("removing a query needs no new approval", !widens(approved, plan([])));

  console.log(`\n${pass} passed, ${fail} failed`);
  await sql.end();
  process.exit(fail ? 1 : 0);
}
main().catch(async (e) => { console.error("FAILED:", e); await sql.end(); process.exit(1); });
