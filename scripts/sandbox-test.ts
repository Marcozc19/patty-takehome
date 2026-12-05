/** Publishes a probe app that attempts sandbox escapes, for scripts/sandbox-test.py to run as a GM. */
import "dotenv/config";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { compileApp } from "../src/server/apps/compiler";
const sql = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false });
(async () => {
  const mode = process.argv[2];
  if (mode === "cleanup") {
    const ids = (await sql`select id from apps where slug = 'sandbox-probe'`).map((r) => r.id);
    if (ids.length) {
      await sql`delete from app_records where app_id in ${sql(ids)}`; await sql`delete from app_runs where app_id in ${sql(ids)}`; await sql`delete from app_audiences where app_id in ${sql(ids)}`;
      await sql`update apps set published_version_id = null where id in ${sql(ids)}`; await sql`delete from app_versions where app_id in ${sql(ids)}`;
      await sql`delete from app_notifications where app_id in ${sql(ids)}`; await sql`delete from apps where id in ${sql(ids)}`;
    }
    console.log("cleaned"); return sql.end();
  }
  const files = { "App.tsx": readFileSync("scripts/probe-app/App.tsx", "utf8") };
  const built = await compileApp(files, { lint: false }); // the probe attempts the blocked calls on purpose
  if (!built.ok) { console.error(built.errors); process.exit(1); }
  const manifest = { name: "Sandbox probe", icon: "ShieldAlert", type: "report", summary: "Security test", about: { uses: [], youChoose: [], youGet: [] },
    roles: { corporate: "-", gm: "-" }, data: ["reviews"], collections: [{ name: "notes", description: "x", schema: { type: "object", required: ["text"], properties: { text: { type: "string" } }, additionalProperties: false } }],
    settings: [], connections: [], ai: false };
  const [t] = await sql`select id from tenants where slug = 'taco-fiesta'`;
  const [app] = await sql`insert into apps (tenant_id, slug, name, summary, status, created_by, published_at) values (${t.id}, 'sandbox-probe', 'Sandbox probe', 'test', 'published', 1, now()) returning id`;
  const [v] = await sql`insert into app_versions (tenant_id, app_id, number, files, manifest, bundle_js, bundle_css, status, created_by) values (${t.id}, ${app.id}, 1, ${sql.json(files)}, ${sql.json(manifest)}, ${built.js}, ${built.css}, 'ready', 1) returning id`;
  await sql`update apps set published_version_id = ${v.id} where id = ${app.id}`;
  await sql`insert into app_audiences (tenant_id, app_id, role) values (${t.id}, ${app.id}, 'gm')`;
  console.log(app.id); await sql.end();
})();
