/**
 * Checks the builder's test runs: saves made in a preview are test data, visible to test runs only,
 * can't touch real records, and can be cleared. Uses the checklist-style app passed as APP_ID (default: newest app with a collection).
 * Run: npx tsx --conditions=react-server scripts/test-mode-check.ts
 */
import "dotenv/config";

(async () => {
  const { client: sql } = await import("../src/db");
  const { ctxForUser } = await import("../src/server/context");
  const { store, countTestRecords, clearTestRecords } = await import("../src/server/apps/store");
  const { parseManifest } = await import("../src/server/apps/manifest");
  const [app] = await sql`select a.id, a.tenant_id, v.id as version_id, v.manifest from apps a join app_versions v on v.id = a.published_version_id
    where ${process.env.APP_ID ? sql`a.id = ${Number(process.env.APP_ID)}` : sql`jsonb_array_length(v.manifest->'collections') > 0`} order by a.id desc limit 1`;
  const manifest = parseManifest(app.manifest);
  const col = manifest.collections[0];
  // Test as the person who made the newest real record (so there is one to compare against).
  const [u] = await sql`select created_by as id from app_records where tenant_id = ${app.tenant_id} and app_id = ${app.id} and not test order by id desc limit 1`;
  if (!u) { console.log("This app has no real records yet; add one in the app first."); process.exit(1); }
  const ctx = (await ctxForUser(u.id))!;
  const scope = (test: boolean) => ({ ctx, appId: app.id as number, versionKey: String(app.version_id), manifest, test });
  let failed = 0;
  const ok = (label: string, pass: boolean, detail = "") => { if (!pass) failed++; console.log(`${pass ? "PASS" : "FAIL"}  ${label}${detail ? "  →  " + detail : ""}`); };

  const liveBefore = await store.list(scope(false), { collection: col.name });
  const sample = liveBefore[0] as Record<string, unknown> | undefined;
  if (!sample) { console.log("No real record to copy the shape from; add one in the app first."); process.exit(1); }
  const { id: _i, locationId: _l, createdById: _c, createdByName: _n, createdAt: _a, updatedAt: _u, ...data } = sample;

  const t = await store.insert(scope(true), { collection: col.name, data }) as { id: number };
  ok("a test run can save as a staff member", Boolean(t.id));
  ok("the test run sees its own save", (await store.list(scope(true), { collection: col.name })).some((r) => (r as { id: number }).id === t.id));
  ok("the published app does not see it", (await store.list(scope(false), { collection: col.name })).length === liveBefore.length);
  let msg = "";
  try { await store.remove(scope(true), { collection: col.name, id: sample.id as number }); } catch (e) { msg = (e as Error).message; }
  ok("a test run cannot change a real record", /real record|can't/.test(msg), msg);
  msg = "";
  try { await store.remove(scope(false), { collection: col.name, id: t.id }); } catch (e) { msg = (e as Error).message; }
  ok("the published app cannot reach a test record", /not found|can't/i.test(msg), msg);
  ok("test data is counted", (await countTestRecords(app.tenant_id, app.id)) >= 1);
  await clearTestRecords(app.tenant_id, app.id);
  ok("clearing removes test data only", (await countTestRecords(app.tenant_id, app.id)) === 0 && (await store.list(scope(false), { collection: col.name })).length === liveBefore.length);
  console.log(failed ? `\n${failed} check(s) failed` : "\nAll test-mode checks passed");
  await sql.end(); process.exit(failed ? 1 : 0);
})();
