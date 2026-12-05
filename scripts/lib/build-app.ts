/**
 * Test helper: creates an app the only way the product allows, through the builder.
 * Starts the scripted mock model in-process (no key, no spend), then drives the real controller exactly like the
 * builder page does: first message → answer the question → approve the plan → the agent writes files and builds.
 * Import it dynamically, after dotenv has loaded: it points the OpenAI client at the mock.
 */
import { startMock } from "../mock-model/server";

export async function buildWithBuilder(request: string, tenantSlug = "taco-fiesta") {
  const port = 4011;
  const stop = await startMock(port);
  process.env.OPENAI_BASE_URL = `http://localhost:${port}/v1`;
  process.env.OPENAI_API_KEY = "test";
  const { client: sql } = await import("../../src/db");
  const { ctxForUser } = await import("../../src/server/context");
  const { runAgent } = await import("../../src/server/agent/controller");
  const { createSession, saveSession } = await import("../../src/server/agent/session");

  const [u] = await sql`select u.id, u.tenant_id from users u join tenants t on t.id = u.tenant_id where t.slug = ${tenantSlug} and u.role = 'corporate' order by u.id limit 1`;
  const ctx = (await ctxForUser(u.id))!;
  // Same rows "Build an app" creates (createAppAction).
  const [app] = await sql`insert into apps (tenant_id, slug, name, summary, icon, status, created_by)
    values (${u.tenant_id}, ${`test-${Date.now().toString(36)}`}, 'New app', ${request.slice(0, 200)}, 'Sparkles', 'draft', ${u.id}) returning id`;
  const s = await createSession(u.tenant_id, app.id, u.id);
  await saveSession(s);

  const events: { type: string; payload: Record<string, unknown> }[] = [];
  const act = (a: Parameters<typeof runAgent>[2]) => runAgent(ctx, app.id, a, (e) => { events.push(e); });
  try {
    await act({ kind: "message", text: request });
    for (let i = 0; i < 6 && events.findLast((e) => e.type === "ask" || e.type === "plan" || e.type === "preview")?.type === "ask"; i++) {
      const ask = events.findLast((e) => e.type === "ask")!;
      await act({ kind: "answer", text: String((ask.payload.options as string[] | undefined)?.[0] ?? "Yes") });
    }
    if (!events.some((e) => e.type === "plan")) throw new Error("The builder never proposed a plan: " + JSON.stringify(events.slice(-3)));
    await act({ kind: "approve_plan" });
  } finally { stop(); }
  const err = events.find((e) => e.type === "error" || e.type === "escalation");
  const [row] = await sql`select a.id, a.tenant_id, a.name, v.id as version_id, v.manifest from apps a join app_versions v on v.id = a.draft_version_id where a.id = ${app.id}`;
  if (!row) throw new Error("The builder did not produce a working build. " + JSON.stringify(err?.payload ?? events.slice(-3)));
  return { app: row as { id: number; tenant_id: number; name: string; version_id: number; manifest: unknown }, events, remove: () => removeApp(app.id) };
}

/** Deletes one app and everything hanging off it (only this app: apps built by people are left alone). */
async function removeApp(appId: number) {
  const { client: sql } = await import("../../src/db");
  await sql`update apps set draft_version_id = null, published_version_id = null where id = ${appId}`;
  await sql`delete from agent_events where session_id in (select id from build_sessions where app_id = ${appId})`;
  const tables = await sql`select table_name from information_schema.columns where table_schema = 'public' and column_name = 'app_id' and table_name <> 'app_versions'`;
  for (const t of tables) await sql`delete from ${sql(t.table_name)} where app_id = ${appId}`;
  await sql`delete from app_versions where app_id = ${appId}`;
  await sql`delete from apps where id = ${appId}`;
}
