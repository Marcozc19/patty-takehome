/**
 * End-to-end check of stored queries without the model: builds a small draft app whose data comes from a stored query
 * (hours worked per employee per week: something no fixed resource provides), saves it as a draft version, and exercises
 * the builder agent's tools the way the agent would.
 *
 * Run: npx tsx --conditions=react-server scripts/app-queries-e2e.ts
 * Then open the printed /apps/<id>/build page: the preview shows the query's rows; "View as" a GM shows only their restaurant.
 * Delete the draft from the Apps page when done.
 */
import "dotenv/config";
process.env.APP_QUERIES = "1"; // for this script only; the server stays as configured

async function main() {
  const { client: sql } = await import("../src/db");
  const { ctxForUser } = await import("../src/server/context");
  const { compileApp } = await import("../src/server/apps/compiler");
  const { parseManifest } = await import("../src/server/apps/manifest");
  const { runTool } = await import("../src/server/agent/tools");
  const { runQuery } = await import("../src/server/apps/queries");

  const [corp] = await sql`select id from users where role = 'corporate' order by id limit 1`;
  const ctx = (await ctxForUser(corp.id))!;
  const steps: string[] = [];
  const env = { ctx, session: { manifest: null, approvedManifest: null, files: {}, state: "planning", appId: 0, tenantId: ctx.tenantId, dirty: false } as never, emit: async (_t: string, p: Record<string, unknown>) => { steps.push(String(p.label ?? _t)); return { id: 0 }; } };

  const query = {
    name: "weekly_hours",
    description: "Hours worked and labor cost per employee per week",
    sql: `select e.name as employee, e.role, l.name as restaurant, date_trunc('week', (s.clock_in at time zone 'America/Los_Angeles'))::date as week,
       round(sum(extract(epoch from s.clock_out - s.clock_in)) / 3600, 1) as hours, round(sum(s.labor_cost_cents) / 100.0, 2) as labor_cost
from shifts s join employees e on e.id = s.employee_id join locations l on l.id = s.location_id
where s.clock_in >= :from and s.clock_in < :to + 1 and (:loc is null or s.location_id = :loc)
group by 1, 2, 3, 4 order by 4 desc, 5 desc`,
    params: [{ name: "from", type: "date" }, { name: "to", type: "date" }, { name: "loc", type: "location", required: false }],
  };

  // 1. The agent's check tool: a good query, then two bad ones.
  const good = await runTool("check_query", query, env);
  console.log("check_query (good):", JSON.stringify(good.output).slice(0, 400));
  const bad1 = await runTool("check_query", { ...query, sql: "select name, hourly_rate_cents from employees" }, env);
  console.log("check_query (pay rates, not in the catalog):", JSON.stringify(bad1.output));
  const bad2 = await runTool("check_query", { ...query, sql: "select set_config('app.tenant_id', '2', true) as x, count(*) as n from reviews", params: [] }, env);
  console.log("check_query (tries to change tenant):", JSON.stringify(bad2.output));

  const manifest = {
    name: "Weekly Hours (query demo)", icon: "Clock", type: "report", open: "direct",
    summary: "Hours worked and labor cost per employee for the last four weeks.",
    about: { uses: ["Clocked shifts recorded in Patty"], youChoose: ["Nothing: it opens on the last four weeks"], youGet: ["Hours and labor cost per employee per week"] },
    roles: { corporate: "See every restaurant.", gm: "See only your own restaurant's team." },
    data: [], collections: [], settings: [], inputs: [], connections: [], ai: false, aiOutputs: [],
    queries: [query],
  };
  // 2. The plan step re-validates every query; a plan carrying a bad one is refused.
  const refused = await runTool("propose_plan", { manifest: { ...manifest, queries: [{ ...query, sql: "select * from users" }] } }, env);
  console.log("propose_plan with a bad query:", JSON.stringify(refused.output).slice(0, 300));
  const accepted = await runTool("propose_plan", { manifest }, env);
  console.log("propose_plan with the good query:", accepted.block ? "accepted (waiting for the builder's approval)" : JSON.stringify(accepted.output));
  console.log("builder would have seen these steps:", steps.join(" | "));

  // 3. Build a real draft that uses it.
  const files = { "App.tsx": `import { useMemo } from "react";
import { platform, useQuery } from "@platform/sdk";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Skeleton } from "@/components/ui/skeleton";

type Row = { employee: string; role: string; restaurant: string; week: string; hours: number; labor_cost: number };

export default function App() {
  const to = platform.context.dataThrough;
  const from = useMemo(() => new Date(Date.parse(to) - 27 * 86400000).toISOString().slice(0, 10), [to]);
  const { data, loading, error } = useQuery<Row>("weekly_hours", { from, to, loc: null });
  const corporate = platform.context.user.role === "corporate";
  const totalHours = (data ?? []).reduce((s, r) => s + Number(r.hours), 0);
  const totalCost = (data ?? []).reduce((s, r) => s + Number(r.labor_cost), 0);
  return (
    <div className="space-y-4 p-1">
      <div className="grid gap-4 sm:grid-cols-3">
        <Card><CardHeader><CardTitle className="text-sm text-muted-foreground">Hours, last 4 weeks</CardTitle></CardHeader><CardContent className="text-2xl font-semibold">{loading ? <Skeleton className="h-8 w-24" /> : Math.round(totalHours).toLocaleString()}</CardContent></Card>
        <Card><CardHeader><CardTitle className="text-sm text-muted-foreground">Labor cost</CardTitle></CardHeader><CardContent className="text-2xl font-semibold">{loading ? <Skeleton className="h-8 w-24" /> : "$" + Math.round(totalCost).toLocaleString()}</CardContent></Card>
        <Card><CardHeader><CardTitle className="text-sm text-muted-foreground">Rows from the stored query</CardTitle></CardHeader><CardContent className="text-2xl font-semibold">{loading ? <Skeleton className="h-8 w-24" /> : (data ?? []).length}</CardContent></Card>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
      <Card>
        <CardHeader><CardTitle className="text-base">Hours per employee per week</CardTitle></CardHeader>
        <CardContent>
          <Table>
            <TableHeader><TableRow><TableHead>Week of</TableHead>{corporate && <TableHead>Restaurant</TableHead>}<TableHead>Employee</TableHead><TableHead>Role</TableHead><TableHead className="text-right">Hours</TableHead><TableHead className="text-right">Labor cost</TableHead></TableRow></TableHeader>
            <TableBody>
              {(data ?? []).slice(0, 40).map((r, i) => (
                <TableRow key={i}><TableCell>{String(r.week).slice(0, 10)}</TableCell>{corporate && <TableCell>{r.restaurant}</TableCell>}<TableCell>{r.employee}</TableCell><TableCell>{r.role}</TableCell><TableCell className="text-right">{Number(r.hours).toFixed(1)}</TableCell><TableCell className="text-right">{"$" + Number(r.labor_cost).toFixed(2)}</TableCell></TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
` };
  const built = await compileApp(files);
  if (!built.ok) { console.log("COMPILE FAILED:\n" + built.errors.join("\n")); await sql.end(); process.exit(1); }
  const m = parseManifest(manifest);
  const j = (v: unknown) => sql`${JSON.stringify(v)}::jsonb`;
  const [app] = await sql`insert into apps (tenant_id, slug, name, summary, icon, status, created_by)
    values (${ctx.tenantId}, ${"query-demo-" + Date.now().toString(36)}, ${m.name}, ${m.summary}, ${m.icon}, 'draft', ${ctx.user.id}) returning id`;
  const [v] = await sql`insert into app_versions (tenant_id, app_id, number, files, manifest, bundle_js, bundle_css, status, notes, created_by)
    values (${ctx.tenantId}, ${app.id}, 1, ${j(files)}, ${j(m)}, ${built.js}, ${built.css}, 'ready', 'Stored-query demo (scripts/app-queries-e2e.ts)', ${ctx.user.id}) returning id`;
  await sql`update apps set draft_version_id = ${v.id} where id = ${app.id}`;
  console.log(`compiled ok (js ${built.js.length} bytes). Draft app ${app.id}, version ${v.id}.`);

  // 4. What the gateway returns for corporate and for a GM, from the same stored SQL.
  const [as] = await sql`select max(date)::text as d from daily_location_sales`;
  const args = { from: new Date(Date.parse(as.d) - 27 * 86400000).toISOString().slice(0, 10), to: as.d, loc: null };
  const [gmUser] = await sql`select id from users where tenant_id = ${ctx.tenantId} and role = 'gm' order by id limit 1`;
  const gm = (await ctxForUser(gmUser.id))!;
  const rc = await runQuery(ctx, m.queries[0] as never, args), rg = await runQuery(gm, m.queries[0] as never, args);
  console.log(`corporate: ${rc.length} rows across ${new Set(rc.map((r) => r.restaurant)).size} restaurants; GM (${gm.locations[0].name}): ${rg.length} rows across ${new Set(rg.map((r) => r.restaurant)).size} restaurant`);
  console.log("first row:", JSON.stringify(rc[0]));
  console.log(`\nOpen http://localhost:3000/apps/${app.id}/build`);
  await sql.end();
}
main().catch((e) => { console.error("FAILED:", e); process.exit(1); });
