/**
 * Scripted stand-in for the OpenAI Responses API, for testing the builder harness without a key or spend.
 * It plays the builder agent's side of a build: get_schema → ask_user → propose_plan → (request_connection) +
 * write_file × N → build → summary. Follow-up messages get a small edit + build.
 * The code it "writes" comes from a fixture picked by the first request:
 *   - a request mentioning "bonus"  → scripts/mock-model/gm-bonus
 *   - anything else                 → scripts/mock-model/competitor-research
 * Both are test data for this fake model only. The real agent never sees them and nothing is installed from them:
 * an app only exists once the builder has built it. Not used in production.
 */
import http from "node:http";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

type Fixture = { files: Record<string, string>; manifest: Record<string, unknown>; question: { question: string; options: string[] }; connection?: { provider: string; reason: string }; done: string };
function load(dir: string): Pick<Fixture, "files" | "manifest"> {
  const DIR = path.join(process.cwd(), dir);
  const files: Record<string, string> = {};
  const walk = (d: string) => { for (const f of readdirSync(d)) { const p = path.join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(f)) files[path.relative(DIR, p)] = readFileSync(p, "utf8"); } };
  walk(DIR);
  return { files, manifest: JSON.parse(readFileSync(path.join(DIR, "manifest.json"), "utf8")) };
}
const FIXTURES: Record<"competitor" | "bonus", Fixture> = {
  competitor: { ...load("scripts/mock-model/competitor-research"),
    question: { question: "How far around each location should it look by default?", options: ["1 mile", "3 miles", "5 miles"] },
    connection: { provider: "google_places", reason: "To find restaurants near each location, with ratings and price levels." },
    done: "Your competitor map is ready. Pick a location and radius above the preview and press Run. It uses sample restaurants until Google Places is connected." },
  bonus: { ...load("scripts/mock-model/gm-bonus"),
    question: { question: "Who should approve a bonus before it is paid?", options: ["Corporate approves", "No approval needed"] },
    done: "Your bonus calculator is ready. Pick a month above the preview to see each location's bonus." },
};
const fixtureOf = new Map<string, Fixture>();

let n = 0;
const id = (p: string) => `${p}_${Date.now().toString(36)}${(++n).toString(36)}`;
const stepOf = new Map<string, number>();
const call = (name: string, args: unknown) => ({ type: "function_call", id: id("fc"), call_id: id("call"), name, arguments: JSON.stringify(args), status: "completed" });
const msg = (text: string) => ({ type: "message", id: id("msg"), role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] });

function script(step: number, body: Record<string, unknown>, fx: Fixture) {
  const { files, manifest } = fx;
  const input = JSON.stringify(body.input ?? "");
  switch (step) {
    case 0: return [call("get_schema", {})];
    case 1: return [msg("Quick question before I plan it."), call("ask_user", fx.question)];
    case 2: return [call("propose_plan", { manifest })];
    case 3:
      if (!input.includes("approved\\\":true")) return [call("propose_plan", { manifest: { ...manifest, summary: manifest.summary } })];
      return [...(fx.connection ? [call("request_connection", fx.connection)] : []),
        ...Object.entries(files).map(([p, c]) => call("write_file", { path: p, content: c }))];
    case 4: return [call("build", {})];
    case 5: return [msg(fx.done)];
    default:
      if (step % 2 === 0) return [call("write_file", { path: "App.tsx", content: files["App.tsx"] }), call("build", {})];
      return [msg("Done. Take a look at the preview.")];
  }
}

function respond(res: http.ServerResponse, body: Record<string, unknown>) {
  const fmt = (body.text as { format?: { name?: string } } | undefined)?.format?.name;
  // platform.ai.complete({ output: "comparison" }) from inside a mini app: a reply in the app's declared shape.
  if (fmt?.startsWith("app_")) {
    const out = { pricePosition: "cheaper", priceEvidence: "Their typical spend is $10 to $15 per person; our mains run $11.50 to $14.95.", summary: "They undercut us slightly on burritos and win on lunch combos. Their delivery accuracy is a weak spot we can beat.",
      theirMenu: ["Super burrito", "Al pastor tacos", "Breakfast burritos (weekends)", "Two-taco lunch combo at $9.99"], overlap: ["Burritos", "Tacos"], gaps: ["Breakfast burritos", "A fixed-price lunch combo", "Salsa bar"],
      guestsPraise: ["Portion size for the price", "Fast line at noon"], guestsComplain: ["Wrong delivery orders", "Guacamole costs extra"],
      anythingElse: "Their weekend breakfast burritos have no answer on our menu.", opportunities: ["Add a two-taco lunch combo near $9.99", "Promote included guacamole on our burrito bowl", "Advertise delivery accuracy on DoorDash"] };
    const r = { id: id("resp"), object: "response", created_at: Date.now() / 1000, status: "completed", model: body.model, output: [msg(JSON.stringify(out))], output_text: JSON.stringify(out), usage: { input_tokens: 900, output_tokens: 200, total_tokens: 1100 } };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r));
    return;
  }
  if (fmt) {
    const out = fmt === "intake"
      ? (/linux|operating system/i.test(String(body.input)) ? { fit: "not_a_mini_app", needs_connections: [], needs_resources: [], reason: "An operating system isn't a restaurant tool.", smaller_alternative: "A dashboard of your locations' daily sales." } : { fit: "fits", needs_connections: [], needs_resources: [], reason: "Fits.", smaller_alternative: "" })
      : { problem_summary: "Mock escalation summary.", severity: "medium", needed_kind: "engineering", needed_detail: "Look at the log." };
    const r = { id: id("resp"), object: "response", created_at: Date.now() / 1000, status: "completed", model: body.model, output: [msg(JSON.stringify(out))], output_text: JSON.stringify(out), usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 } };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r));
    return;
  }
  const prev = body.previous_response_id as string | undefined;
  const step = prev ? (stepOf.get(prev) ?? 0) + 1 : 0;
  const fx = (prev && fixtureOf.get(prev)) || (/bonus/i.test(JSON.stringify(body.input ?? "")) ? FIXTURES.bonus : FIXTURES.competitor);
  const output = script(step, body, fx);
  const rid = id("resp");
  stepOf.set(rid, step);
  fixtureOf.set(rid, fx);
  const text = output.filter((o) => o.type === "message").map((o) => (o as ReturnType<typeof msg>).content[0].text).join("");
  const full = { id: rid, object: "response", created_at: Date.now() / 1000, status: "completed", model: body.model, output, output_text: text, usage: { input_tokens: 5000, output_tokens: 800, total_tokens: 5800 } };
  res.writeHead(200, { "content-type": "text/event-stream" });
  let seq = 0;
  const ev = (type: string, data: Record<string, unknown>) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: seq++, ...data })}\n\n`);
  ev("response.created", { response: { ...full, status: "in_progress", output: [], output_text: "" } });
  setTimeout(() => { ev("response.completed", { response: full }); res.end(); }, 300);
}

/** Starts the mock on `port`. Resolves to a stop function. */
export function startMock(port = 4010): Promise<() => void> {
  const server = http.createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      if (req.method === "POST" && req.url?.endsWith("/responses")) {
        try { respond(res, JSON.parse(data)); } catch (e) { console.error(e); res.writeHead(500).end(); }
      } else res.writeHead(404).end();
    });
  });
  return new Promise((resolve, reject) => { server.once("error", reject); server.listen(port, () => resolve(() => server.close())); });
}
