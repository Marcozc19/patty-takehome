/**
 * Proves that write rules inside a mini app are enforced by the gateway, not by the app's UI.
 * Uses the seeded GM Bonus Calculator: GMs may submit a payout, only corporate may approve or edit one,
 * assistant GMs and kitchen managers may not write at all. Run: npm run test:roles
 */
import "dotenv/config";
import { client as sql } from "../src/db";
import { ctxForUser } from "../src/server/context";
import { store } from "../src/server/apps/store";
import { parseManifest } from "../src/server/apps/manifest";

let failed = 0;
const expect = async (label: string, want: "ALLOWED" | "REJECTED", fn: () => Promise<unknown>) => {
  let got: "ALLOWED" | "REJECTED" = "ALLOWED", detail = "";
  try { const r = await fn(); detail = JSON.stringify(r)?.slice(0, 90) ?? ""; } catch (e) { got = "REJECTED"; detail = (e as Error).message; }
  if (got !== want) failed++;
  console.log(`${got === want ? "PASS" : "FAIL"}  ${got.padEnd(8)} ${label}  →  ${detail}`);
};

(async () => {
  const [app] = await sql`select a.id, a.tenant_id, v.id as version_id, v.manifest from apps a join app_versions v on v.id = a.published_version_id where a.slug = 'gm-bonus'`;
  const manifest = parseManifest(app.manifest);
  const user = async (role: string, tenantId: number, locationId?: number) => {
    const [u] = await sql`select id from users where role::text = ${role} and tenant_id = ${tenantId} ${locationId ? sql`and location_id = ${locationId}` : sql``} order by id limit 1`;
    return { ctx: (await ctxForUser(u.id))!, appId: app.id as number, versionKey: String(app.version_id), manifest };
  };
  const [loc] = await sql`select id from locations where tenant_id = ${app.tenant_id} and name = 'Downtown SJ'`;
  const [otherTenant] = await sql`select id from tenants where id <> ${app.tenant_id} limit 1`;
  const gm = await user("gm", app.tenant_id, loc.id), agm = await user("agm", app.tenant_id, loc.id), km = await user("kitchen_manager", app.tenant_id, loc.id);
  const corp = await user("corporate", app.tenant_id), outsider = await user("corporate", otherTenant.id);
  const payout = { month: "2026-11", amount: 250, fiveStarCount: 10, status: "approved", approvedBy: "Me" };

  let id = 0;
  await expect("GM submits a payout marked approved (stored as pending)", "ALLOWED", async () => {
    const r = (await store.insert(gm, { collection: "payouts", data: payout })) as unknown as { id: number; status: string; approvedBy?: string };
    id = r.id;
    if (r.status !== "pending" || r.approvedBy) throw new Error("restricted fields were not reset: " + JSON.stringify(r));
    return { status: r.status };
  });
  await expect("GM approves their own payout", "REJECTED", () => store.update(gm, { collection: "payouts", id, patch: { status: "approved" } }));
  await expect("GM raises the amount", "REJECTED", () => store.update(gm, { collection: "payouts", id, patch: { amount: 9999 } }));
  await expect("GM deletes the payout", "REJECTED", () => store.remove(gm, { collection: "payouts", id }));
  await expect("Assistant GM submits a payout", "REJECTED", () => store.insert(agm, { collection: "payouts", data: payout }));
  await expect("Kitchen manager edits the payout", "REJECTED", () => store.update(km, { collection: "payouts", id, patch: { amount: 1 } }));
  await expect("Assistant GM can still read it", "ALLOWED", async () => ((await store.list(agm, { collection: "payouts" })) as unknown[]).length + " records");
  await expect("Another restaurant's corporate user edits it", "REJECTED", () => store.update(outsider, { collection: "payouts", id, patch: { amount: 1 } }));
  await expect("Another restaurant's corporate user sees no records", "ALLOWED", async () => {
    const n = ((await store.list(outsider, { collection: "payouts" })) as unknown[]).length;
    if (n) throw new Error(`saw ${n} records from another tenant`);
    return "0 records";
  });
  await expect("Corporate approves it", "ALLOWED", () => store.update(corp, { collection: "payouts", id, patch: { status: "approved", approvedBy: "Priya Shah" } }));

  await sql`delete from app_records where id = ${id}`; // leave demo data untouched
  await sql.end();
  console.log(failed ? `\n${failed} check(s) failed` : "\nAll role checks passed");
  process.exit(failed ? 1 : 0);
})();
