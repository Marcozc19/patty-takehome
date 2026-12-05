/**
 * Seeds the hand-written reference app (GM Bonus Calculator) for Taco Fiesta:
 * compiles it with the real compiler, publishes it to corporate + all GMs, sets a
 * per-location override (Palo Alto: $30/review) and a few payout records.
 * Run after db:seed:  npm run db:seed-apps
 */
import "dotenv/config";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { compileApp } from "../server/apps/compiler";
import { parseManifest } from "../server/apps/manifest";

const sql = postgres(process.env.DATABASE_URL!, { max: 2, prepare: false });

function readApp(dir: string) {
  const files: Record<string, string> = {};
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = path.join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(f)) files[path.relative(dir, p)] = readFileSync(p, "utf8");
    }
  };
  walk(dir);
  return { files, manifest: parseManifest(JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8"))) };
}

async function main() {
  await sql`truncate apps, app_versions, app_audiences, app_records, app_settings, app_messages, connections, connection_calls,
    app_feedback, app_feedback_replies, app_requests, escalations, agent_events, build_sessions, app_notifications restart identity cascade`;

  const [tenant] = await sql`select id from tenants where slug = 'taco-fiesta'`;
  const [priya] = await sql`select id from users where tenant_id = ${tenant.id} and role = 'corporate' order by id limit 1`;
  const gms = await sql`select id, location_id from users where tenant_id = ${tenant.id} and role = 'gm' order by id`;
  const locs = await sql`select id, name from locations where tenant_id = ${tenant.id} order by id`;
  const loc = (name: string) => locs.find((l) => l.name === name)!.id;

  const { files, manifest } = readApp(path.join(__dirname, "../miniapps/gm-bonus"));
  const built = await compileApp(files);
  if (!built.ok) throw new Error("Reference app failed to compile:\n" + built.errors.join("\n"));

  const [app] = await sql`insert into apps (tenant_id, slug, name, summary, icon, status, created_by, published_at, created_at)
    values (${tenant.id}, 'gm-bonus', ${manifest.name}, ${manifest.summary}, ${manifest.icon}, 'published', ${priya.id}, now() - interval '9 days', now() - interval '10 days') returning id`;
  const [v] = await sql`insert into app_versions (tenant_id, app_id, number, files, manifest, bundle_js, bundle_css, status, notes, created_by, created_at)
    values (${tenant.id}, ${app.id}, 1, ${sql.json(files)}, ${sql.json(manifest as never)}, ${built.js}, ${built.css}, 'ready', 'First version', ${priya.id}, now() - interval '9 days') returning id`;
  await sql`update apps set published_version_id = ${v.id} where id = ${app.id}`;
  await sql`insert into app_audiences (tenant_id, app_id, role, location_id) values (${tenant.id}, ${app.id}, 'corporate', null), (${tenant.id}, ${app.id}, 'gm', null)`;

  // Settings: brand defaults + a Palo Alto override
  await sql`insert into app_settings (tenant_id, app_id, location_id, values, updated_by) values
    (${tenant.id}, ${app.id}, null, ${sql.json({ perFiveStar: 25, monthlyCap: 1000, countSurveys: true })}, ${priya.id}),
    (${tenant.id}, ${app.id}, ${loc("Palo Alto")}, ${sql.json({ perFiveStar: 30 })}, ${priya.id})`;

  // Some payout history (Downtown SJ deliberately has not submitted November → demo moment)
    const gmAt = (name: string) => gms.find((g) => g.location_id === loc(name))!.id;
  // Payout history computed from real review data with the same rules the app uses.
  // (Downtown SJ deliberately has not submitted November → demo moment.)
  const rate = (name: string) => (name === "Palo Alto" ? 30 : 25);
  const plan: [string, string, "pending" | "approved"][] = [
    ["Santana Row", "2026-10", "approved"], ["Mountain View", "2026-10", "approved"], ["Palo Alto", "2026-10", "approved"], ["Downtown SJ", "2026-10", "approved"],
    ["Santana Row", "2026-11", "pending"], ["Palo Alto", "2026-11", "pending"],
  ];
  for (const [name, month, status] of plan) {
    const [{ n }] = await sql`select count(*)::int as n from reviews where location_id = ${loc(name)} and rating = 5
      and to_char(created_at at time zone 'America/Los_Angeles', 'YYYY-MM') = ${month}`;
    const amount = Math.min(n * rate(name), 1000);
    await sql`insert into app_records (tenant_id, app_id, collection, location_id, data, created_by, created_at) values
      (${tenant.id}, ${app.id}, 'payouts', ${loc(name)}, ${sql.json({ month, amount, fiveStarCount: n, status, ...(status === "approved" ? { approvedBy: "Priya Shah" } : {}) })}, ${gmAt(name)}, now() - interval '3 days')`;
  }
  // "New app" notices for GMs who haven't opened it yet
  for (const g of gms) await sql`insert into app_notifications (tenant_id, user_id, app_id, kind, body) values (${tenant.id}, ${g.id}, ${app.id}, 'app_published', 'See your monthly bonus and submit it for approval.')`;

  console.log(`Seeded ${manifest.name} (app ${app.id}, version ${v.id})`);
  await sql.end();
}
main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });
