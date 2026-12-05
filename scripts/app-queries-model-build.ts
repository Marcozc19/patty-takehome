/**
 * A real model-driven build with stored queries switched on (for this process only): creates a draft app, sends the
 * request to the builder agent, answers its questions, approves the plan, and continues until a build passes.
 * Prints what the agent did and writes the full event log as JSON.
 *
 * Run: npx tsx --conditions=react-server scripts/app-queries-model-build.ts [log.json] ["request text"]
 * Costs real tokens. Delete the draft from the Apps page when done.
 */
import "dotenv/config";
import { writeFileSync } from "node:fs";
process.env.APP_QUERIES = "1";

const REQUEST = process.argv[3] ?? "I want to see which menu items sell best at different times of day. For a date range and a restaurant I pick, show units sold and revenue per menu item split by daypart (breakfast, lunch, afternoon, dinner, late night), and highlight the top item in each daypart. GMs should only see their own restaurant.";
const LOG = process.argv[2] ?? "model-build-log.json";

async function main() {
  const { client: sql } = await import("../src/db");
  const { ctxForUser } = await import("../src/server/context");
  const { runAgent } = await import("../src/server/agent/controller");
  const { createSession, saveSession, latestSession } = await import("../src/server/agent/session");
  const { runQuery } = await import("../src/server/apps/queries");

  const [corp] = await sql`select id from users where role = 'corporate' order by id limit 1`;
  const ctx = (await ctxForUser(corp.id))!;
  const [app] = await sql`insert into apps (tenant_id, slug, name, summary, icon, status, created_by)
    values (${ctx.tenantId}, ${"app-" + Date.now().toString(36)}, 'New app', ${REQUEST.slice(0, 200)}, 'Sparkles', 'draft', ${ctx.user.id}) returning id`;
  const s0 = await createSession(ctx.tenantId, app.id, ctx.user.id);
  s0.userRequest = REQUEST; await saveSession(s0);
  console.log(`draft app ${app.id}\nREQUEST: ${REQUEST}\n`);

  type Ev = { type: string; payload: Record<string, unknown>; at: number };
  const all: Ev[] = [];
  const t0 = Date.now();
  const save = () => writeFileSync(LOG, JSON.stringify(all, null, 1));
  const step = async (action: Parameters<typeof runAgent>[2]) => {
    const evs: Ev[] = [];
    let text = "";
    await runAgent(ctx, app.id, action, (e) => {
      if (e.type === "delta" || e.type === "text_delta") { text += String(e.payload.text ?? e.payload.delta ?? ""); return; }
      const ev = { type: e.type, payload: e.payload, at: Math.round((Date.now() - t0) / 1000) };
      evs.push(ev); all.push(ev);
      const p = e.payload;
      if (e.type === "step") console.log(`  [${ev.at}s] step: ${p.label}${p.status === "error" ? "  (ERROR) " + String(p.detail ?? "").slice(0, 600) : ""}`);
      else if (e.type === "assistant_text") console.log(`  [${ev.at}s] agent: ${String(p.text).slice(0, 500)}`);
      else if (e.type === "ask") console.log(`  [${ev.at}s] ASK: ${p.question}  options: ${JSON.stringify(p.options)}`);
      else if (e.type === "plan") console.log(`  [${ev.at}s] PLAN: ${(p.manifest as { name: string }).name}`);
      else if (!["done", "user_message"].includes(e.type)) console.log(`  [${ev.at}s] ${e.type}: ${JSON.stringify(p).slice(0, 400)}`);
    });
    save();
    return evs;
  };

  let action: Parameters<typeof runAgent>[2] = { kind: "message", text: REQUEST };
  let outcome = "ran out of rounds";
  for (let round = 0; round < 14; round++) {
    console.log(`> ${action.kind}${"text" in action ? ": " + action.text.slice(0, 120) : ""}`);
    const evs = await step(action);
    const last = (t: string) => [...evs].reverse().find((e) => e.type === t);
    if (evs.some((e) => e.type === "escalation" && e.payload.status !== "draft")) { outcome = "escalated"; break; }
    if (last("preview")) { outcome = "built"; break; }
    const ask = last("ask"), plan = last("plan"), connect = last("connect"), done = last("done");
    if (plan && (!ask || evs.indexOf(plan) > evs.indexOf(ask))) action = { kind: "approve_plan" };
    else if (ask) { const o = (ask.payload.options as string[]) ?? []; action = { kind: "answer", text: o[0] ?? "Use your best judgment and keep it simple." }; }
    else if (connect) { outcome = "asked for a connection"; break; }
    else if (last("intake") && !done?.payload.resume && evs.every((e) => e.type !== "step")) { outcome = "stopped at intake"; break; }
    else action = { kind: "continue" };
  }

  const s = (await latestSession(ctx.tenantId, app.id))!;
  console.log(`\nOUTCOME: ${outcome} after ${Math.round((Date.now() - t0) / 1000)}s. state=${s.state} turns=${s.turns} tokens=${s.tokens} buildFailStreak=${s.buildFailStreak}`);
  const m = s.approvedManifest ?? s.manifest;
  if (m) {
    console.log("\nMANIFEST (without queries):", JSON.stringify({ ...m, queries: undefined }, null, 1));
    for (const q of m.queries ?? []) console.log(`\nQUERY ${q.name}: ${q.description}\nparams: ${JSON.stringify(q.params)}\n${q.sql}`);
  }
  for (const [name, src] of Object.entries(s.files)) console.log(`\n===== ${name} (${src.length} chars) =====\n${src}`);

  // Run each stored query as corporate and as a GM.
  if (m?.queries?.length) {
    const [as] = await sql`select max(date)::text as d from daily_location_sales`;
    const [gmUser] = await sql`select id from users where tenant_id = ${ctx.tenantId} and role = 'gm' order by id limit 1`;
    const gm = (await ctxForUser(gmUser.id))!;
    for (const q of m.queries) {
      const args = (c: typeof ctx) => Object.fromEntries(q.params.map((p) => [p.name,
        p.type === "date" ? (/(from|start|since|begin)/i.test(p.name) ? new Date(Date.parse(as.d) - 27 * 86400000).toISOString().slice(0, 10) : as.d)
          : p.type === "location" ? c.locationIds[0] : p.type === "number" ? 10 : p.type === "boolean" ? true : ""]));
      for (const [who, c] of [["corporate", ctx], ["gm", gm]] as const) {
        try {
          const t = Date.now(); const rows = await runQuery(c, q as never, args(c));
          console.log(`\nRUN ${q.name} as ${who} ${JSON.stringify(args(c))}: ${rows.length} rows in ${Date.now() - t} ms. first: ${JSON.stringify(rows[0])}`);
        } catch (e) { console.log(`\nRUN ${q.name} as ${who}: FAILED ${(e as Error).message}`); }
      }
    }
  }
  console.log(`\nOpen http://localhost:3000/apps/${app.id}/build`);
  await sql.end();
}
main().catch((e) => { console.error("FAILED:", e); process.exit(1); });
