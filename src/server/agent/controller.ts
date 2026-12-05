import "server-only";
import type { ResponseInputItem, ResponseFunctionToolCall } from "openai/resources/responses/responses";
import { client as sql } from "@/db";

/** JSON param (the drizzle client passes json values through unserialized, so stringify + cast). */
const j = (v: unknown) => sql`${JSON.stringify(v ?? null)}::jsonb`;
import type { Ctx } from "../context";
import { openai, fastJson, aiConfigured, AGENT_MODEL } from "../ai/openai";
import { RESOURCES } from "../apps/manifest";
import { PROVIDERS } from "../apps/connections";
import { systemPrompt } from "./prompt";
import { TOOL_DEFS, runTool, isBlocking, type Emit } from "./tools";
import { latestSession, createSession, saveSession, logEvent, updateEvent, recentEvents, type Session } from "./session";

/**
 * Session controller (plain code, not an LLM): owns state, budgets, the event log and hand-offs.
 * Around one builder agent (OpenAI tool-calling loop) it runs: an intake classifier (1 call), deterministic build
 * checks (in the `build` tool), a rules-based stuck monitor, and an escalation writer (1 call).
 * See docs/agent-harness-design.md "Agent topology".
 */

export type Action =
  | { kind: "message"; text: string }
  | { kind: "approve_plan" }
  | { kind: "revise_plan"; text: string }
  | { kind: "answer"; text: string }
  | { kind: "preview_error"; message: string }
  | { kind: "continue" };

export type Send = (e: { type: string; id?: number; payload: Record<string, unknown> }) => void;

// Budgets (per session unless noted). Hitting one escalates instead of silently stopping.
const MAX_SESSION_TURNS = 80;
const MAX_SESSION_TOKENS = 2_500_000;
const MAX_TURNS_PER_REQUEST = 30;
const MAX_REQUEST_MS = 6 * 60_000;
const MAX_BUILD_FAILS = 5; // "up to 5 fix attempts → escalate"
const SOFT_BUILD_FAILS = 3;
const SOFT_NO_PREVIEW = 8, HARD_NO_PREVIEW = 14;
const MAX_AUTO_FIXES = 2; // preview crashed → automatic fix attempts

/**
 * Frustration, not bug reports: "the map doesn't work on my phone" is normal feedback and goes to the agent.
 * Two of these without a working build in between hands off to the team; a passing build clears the count.
 */
const FRUSTRATED = /\b(this|it) (still )?(isn'?t|is not|doesn'?t|does not) work(ing)?\b(?! (on|in|when|if|for|with))|nothing works|still broken|useless|frustrat|give up|giving up|this sucks|waste of (my )?time|fed up/i;

const running = new Set<number>();

export async function runAgent(ctx: Ctx, appId: number, action: Action, send: Send) {
  if (ctx.role !== "corporate") throw new Error("Only corporate can build apps.");
  let session = await latestSession(ctx.tenantId, appId);
  if (!session) session = await createSession(ctx.tenantId, appId, ctx.user.id);
  if (running.has(session.id)) {
    send({ type: "error", payload: { message: "The builder is already working on this app. Wait for it to finish." } });
    return;
  }
  running.add(session.id);
  const s = session;
  const emit: Emit = async (type, payload) => {
    const r = await logEvent(s.id, type, payload);
    send({ type, id: r.id, payload });
    return r;
  };
  try {
    await handle(ctx, s, action, emit, send);
  } catch (e) {
    console.error("[agent]", e);
    await emit("error", { message: friendlyError(e) });
  } finally {
    await saveSession(s);
    running.delete(s.id);
    send({ type: "done", payload: { state: s.state } });
  }
}

function friendlyError(e: unknown): string {
  const msg = (e as Error)?.message ?? String(e);
  if (/OPENAI_API_KEY/.test(msg)) return "The app builder isn't set up yet: add OPENAI_API_KEY to .env and restart.";
  if (/401|invalid api key|Incorrect API key/i.test(msg)) return "OpenAI rejected the API key. Check OPENAI_API_KEY in .env.";
  if (/429|rate limit/i.test(msg)) return "OpenAI is rate-limiting us. Wait a minute and press Continue.";
  return `Something went wrong while building: ${msg.slice(0, 200)}. Press Continue to retry.`;
}

async function handle(ctx: Ctx, s: Session, action: Action, emit: Emit, send: Send) {
  if (!aiConfigured()) {
    await emit("error", { message: "The app builder isn't set up yet: add OPENAI_API_KEY to .env and restart the server." });
    return;
  }
  const p = s.pending;
  let input: ResponseInputItem[] = [];

  if (action.kind === "message" || action.kind === "revise_plan" || action.kind === "answer") {
    const text = action.text.trim().slice(0, 4000);
    if (!text) return;
    await emit("user_message", { text });
    if (!s.userRequest) s.userRequest = text;

    // Stuck monitor, user side: asking for a person → hand off now; frustration → offer a smaller version, then hand off.
    if (/\b(talk|speak|chat)\s+(to|with)\s+(a\s+)?(human|person|someone|engineer|support)|\breal person\b|\bescalate\b|\bcontact (your|the) team\b/i.test(text)) {
      if (p.waiting) await answerWaiting(s, { cancelled: true, note: "The builder asked for a person." });
      await escalate(ctx, s, emit, { trigger: "user_requested", severity: "medium" });
      return;
    }
    if (FRUSTRATED.test(text)) {
      p.frustration = (p.frustration ?? 0) + 1;
      if (p.frustration >= 2) {
        if (p.waiting) await answerWaiting(s, { cancelled: true });
        await escalate(ctx, s, emit, { trigger: "user_frustration", severity: "medium" });
        return;
      }
    }

    if (p.waiting) {
      // A typed message while a plan/question is open answers it.
      const w = p.waiting;
      const output = w.name === "propose_plan" ? { approved: false, feedback: text } : { answer: text };
      await settleCard(w, w.name === "propose_plan" ? "changes_requested" : "answered", text);
      input = takeResults(s, w.callId, output);
    } else {
      if (s.state === "intake" || s.state === "escalated" && !s.approvedManifest) {
        const go = await intake(ctx, s, text, emit);
        if (!go.proceed) return;
        input.push({ role: "developer", content: go.note });
      }
      input.push({ role: "user", content: text });
    }
    if ((p.frustration ?? 0) === 1 && FRUSTRATED.test(text)) {
      input.push({ role: "developer", content: "The builder sounds frustrated. Say plainly what isn't working, then use ask_user to offer a smaller version or a different approach." });
    }
  } else if (action.kind === "approve_plan") {
    const w = p.waiting;
    if (!w || w.name !== "propose_plan" || !s.manifest) { await emit("error", { message: "There's no plan waiting for approval." }); return; }
    s.approvedManifest = s.manifest;
    s.state = "building";
    await settleCard(w, "approved");
    await emit("notice", { text: "Plan approved" });
    input = takeResults(s, w.callId, { approved: true, note: "Approved. If the app uses an outside service, call request_connection now; then write the files and build." });
  } else if (action.kind === "preview_error") {
    if ((p.autoFixes ?? 0) >= MAX_AUTO_FIXES || s.state !== "preview") return;
    p.autoFixes = (p.autoFixes ?? 0) + 1;
    await emit("step", { label: "The preview hit an error, fixing it", tool: "render_check", status: "error", detail: action.message.slice(0, 500) });
    input = [{ role: "developer", content: `Render check: the preview crashed while rendering with this error: ${action.message.slice(0, 1500)}. Fix it and build again.` }];
  } else if (action.kind === "continue") {
    if (p.waiting) { await emit("notice", { text: "Waiting for your answer above." }); return; }
    input = [{ role: "developer", content: "Continue where you left off. If the app isn't building yet, finish it and call build." }];
  }
  if (action.kind !== "preview_error") p.autoFixes = 0;

  await loop(ctx, s, input, emit, send);
}

/** Mark a plan/question card as settled in the log so the chat shows its final state after a reload. */
async function settleCard(w: NonNullable<Session["pending"]["waiting"]>, status: string, reply?: string) {
  const eventId = (w.args as { __eventId?: number }).__eventId;
  if (!eventId) return;
  const [r] = await sql`select payload from agent_events where id = ${eventId}`;
  if (r) await updateEvent(eventId, { ...r.payload, status, reply: reply ?? null });
}

function takeResults(s: Session, callId: string, output: unknown): ResponseInputItem[] {
  const items: ResponseInputItem[] = (s.pending.results ?? []).map((r) => ({ type: "function_call_output", call_id: r.call_id, output: r.output }));
  items.push({ type: "function_call_output", call_id: callId, output: JSON.stringify(output) });
  s.pending.waiting = undefined;
  s.pending.results = undefined;
  return items;
}

async function answerWaiting(s: Session, output: unknown) {
  // Close the open call so the conversation stays valid for the next turn.
  const w = s.pending.waiting!;
  await settleCard(w, "cancelled");
  const items = takeResults(s, w.callId, output);
  s.pending.closing = items;
}


// ── Intake classifier ────────────────────────────────────────────────────
type Intake = { fit: "fits" | "missing_connection" | "missing_resource" | "needs_write_access" | "not_a_mini_app"; needs_connections: string[]; needs_resources: string[]; reason: string; smaller_alternative: string };

async function intake(ctx: Ctx, s: Session, text: string, emit: Emit): Promise<{ proceed: boolean; note: string }> {
  s.state = "intake";
  // A follow-up after a declined request ("sure, build that instead") only makes sense with what was offered.
  const [last] = await sql`select payload from agent_events where session_id = ${s.id} and type = 'intake_result' order by seq desc limit 1`;
  const lp = last?.payload as (Intake & { request?: string }) | undefined;
  const prior = lp && lp.fit === "not_a_mini_app" ? { request: lp.request ?? s.userRequest, reason: lp.reason, alternative: lp.smaller_alternative } : null;
  const context = prior ? ` Context: the builder first asked for "${prior.request.slice(0, 300)}", which was declined (${prior.reason}). We offered instead: "${prior.alternative}". Their next message replies to that offer; if they accept, plan the offered tool.` : "";
  let r: Intake;
  try {
    r = await fastJson<Intake>({
      name: "intake",
      system: `You screen requests for a restaurant platform's mini-app builder. A mini app is a small React tool (one screen) that can: read the organization's platform data (read-only resources: ${RESOURCES.join(", ")}), store its own records (simple collections), call these outside services through a proxy: ${Object.keys(PROVIDERS).join(", ")} (Google Places: nearby restaurants, ratings, price level), and call an AI text model. It cannot: write to core platform data (orders, menus, purchase orders, schedules, payroll), run server code or scheduled/background jobs, call services not in the list (e.g. Toast POS, Yelp API, payroll systems), send emails/SMS, or be a large system.
Classify the request:
- fits: can be built with the above.
- missing_connection: needs an outside service not in the list (put it in needs_connections). A partial version may still be buildable.
- missing_resource: needs platform data not in the resources (put it in needs_resources).
- needs_write_access: needs writes to core data or server/scheduled code.
- not_a_mini_app: not a tool for this platform, or far too large (e.g. "build an operating system", "a full POS").
reason: one sentence. smaller_alternative: one sentence describing a mini app that could be built instead (empty if fits).`,
      input: prior ? `Earlier request (declined): ${prior.request}\nWhy: ${prior.reason}\nSmaller alternative we offered: ${prior.alternative || "none"}\n\nThe builder now replies: ${text}\n\nIf the reply accepts the alternative or describes a smaller tool, classify THAT tool, not the earlier request.` : text,
      schema: {
        type: "object", additionalProperties: false,
        required: ["fit", "needs_connections", "needs_resources", "reason", "smaller_alternative"],
        properties: {
          fit: { type: "string", enum: ["fits", "missing_connection", "missing_resource", "needs_write_access", "not_a_mini_app"] },
          needs_connections: { type: "array", items: { type: "string" } },
          needs_resources: { type: "array", items: { type: "string" } },
          reason: { type: "string" }, smaller_alternative: { type: "string" },
        },
      },
    });
  } catch (e) {
    console.warn("[agent] intake classifier failed, proceeding", e);
    return { proceed: true, note: "Intake check unavailable; judge scope yourself." + context };
  }
  await logEvent(s.id, "intake_result", { ...r, request: text });
  if (r.fit === "fits") { s.state = "clarifying"; return { proceed: true, note: "Intake: fits the mini-app contract." + context }; }

  if (r.fit === "not_a_mini_app") {
    await emit("intake", { fit: r.fit, reason: r.reason, alternative: r.smaller_alternative });
    await emit("assistant_text", { text: `That's bigger than what a mini app can do here. ${r.reason}${r.smaller_alternative ? `\n\nI could build this instead: ${r.smaller_alternative} Want me to?` : ""}` });
    await writeEscalation(ctx, s, { trigger: "out_of_scope", severity: "low", problemSummary: `Request declined at intake: ${r.reason}`, needed: { alternative: r.smaller_alternative } });
    s.state = "intake";
    return { proceed: false, note: "" };
  }
  // Partly buildable: log the gap for the Patty team, then build what's possible.
  const trigger = r.fit === "needs_write_access" ? "needs_write_access" : r.fit;
  const needed = r.fit === "missing_connection" ? { connections: r.needs_connections } : r.fit === "missing_resource" ? { resources: r.needs_resources } : { write_access: true };
  await writeEscalation(ctx, s, { trigger, severity: r.fit === "needs_write_access" ? "medium" : "low", problemSummary: `Intake: ${r.reason}`, needed });
  await emit("intake", { fit: r.fit, reason: r.reason, alternative: r.smaller_alternative });
  s.state = "clarifying";
  return {
    proceed: true,
    note: `Intake check: ${r.fit}. ${r.reason} The Patty team has been notified about the missing piece. Build the closest version that IS possible (${r.smaller_alternative || "read-only / available data only"}), and tell the builder plainly what's left out and that the team was notified.` + context,
  };
}

// ── Builder agent loop ───────────────────────────────────────────────────
async function loop(ctx: Ctx, s: Session, input: ResponseInputItem[], emit: Emit, send: Send) {
  const p = s.pending;
  if (p.closing) { input = [...p.closing, ...input]; p.closing = undefined; }
  const started = Date.now();
  if (s.state === "intake") s.state = "clarifying";

  for (let i = 0; i < MAX_TURNS_PER_REQUEST; i++) {
    if (s.turns >= MAX_SESSION_TURNS || s.tokens >= MAX_SESSION_TOKENS) {
      await escalate(ctx, s, emit, { trigger: "budget_exceeded", severity: "medium" }, input);
      return;
    }
    if (Date.now() - started > MAX_REQUEST_MS) {
      await emit("notice", { text: "Paused to check in. Press Continue to keep going." });
      p.pendingInput = input;
      return;
    }
    if (p.pendingInput) { input = [...p.pendingInput, ...input]; p.pendingInput = undefined; }

    const stream = openai().responses.stream({
      model: AGENT_MODEL,
      instructions: systemPrompt(),
      input,
      previous_response_id: p.previousResponseId,
      tools: TOOL_DEFS,
      parallel_tool_calls: true,
      reasoning: { effort: "medium" },
      max_output_tokens: 32_000,
      store: true, // needed for previous_response_id chaining across HTTP requests
    });
    let streamedText = "";
    stream.on("response.output_text.delta", (e) => { streamedText += e.delta; send({ type: "text_delta", payload: { delta: e.delta } }); });
    const res = await stream.finalResponse();
    s.turns++; s.turnsSincePreview++;
    s.tokens += res.usage?.total_tokens ?? 0;
    p.previousResponseId = res.id;
    await logEvent(s.id, "model_turn", { responseId: res.id, usage: res.usage ?? null, status: res.status });

    const text = res.output_text?.trim();
    if (text) await emit("assistant_text", { text });
    else if (streamedText) send({ type: "text_reset", payload: {} });

    if (res.status === "incomplete") {
      input = [{ role: "developer", content: "Your last response was cut off (output limit). Write smaller pieces: one file per write_file call." }];
      // Any function calls in a cut-off response are unusable; answer them so the chain stays valid.
      const calls = (res.output.filter((o) => o.type === "function_call") as unknown as ResponseFunctionToolCall[]);
      input = [...calls.map((c) => ({ type: "function_call_output" as const, call_id: c.call_id, output: JSON.stringify({ error: "Cut off before finishing. Try again in smaller pieces." }) })), ...input];
      continue;
    }

    const calls = (res.output.filter((o) => o.type === "function_call") as unknown as ResponseFunctionToolCall[]);
    if (!calls.length) {
      // "Done" only counts after a passing build: nudge once if files changed since the last build.
      if (s.dirty || (Object.keys(s.files).length && s.state === "building")) {
        if (!p.nudged) { p.nudged = true; input = [{ role: "developer", content: "You changed files but haven't run a passing build. Call build now and fix any errors." }]; continue; }
      }
      p.nudged = false;
      if (s.state === "building" || s.state === "clarifying") s.state = s.files["App.tsx"] && !s.dirty ? "preview" : s.state;
      return;
    }

    const results: { call_id: string; output: string }[] = [];
    let waiting: NonNullable<Session["pending"]["waiting"]> | null = null;
    let stop = false;
    for (const call of calls) {
      let args: Record<string, unknown>;
      try { args = JSON.parse(call.arguments || "{}"); } catch { results.push({ call_id: call.call_id, output: JSON.stringify({ error: "Invalid JSON arguments. Try again." }) }); continue; }
      await logEvent(s.id, "tool_call", { name: call.name, callId: call.call_id, args: summarizeArgs(call.name, args) });

      if (isBlocking(call.name) && waiting) {
        results.push({ call_id: call.call_id, output: JSON.stringify({ error: "Only one plan or question at a time. Ask again after the builder answers." }) });
        continue;
      }
      const r = await runTool(call.name, args, { ctx, session: s, emit });
      if (r.block) {
        const ev = call.name === "propose_plan" || call.name === "update_manifest"
          ? await emit("plan", { manifest: s.manifest as unknown as Record<string, unknown>, status: "pending", revision: Boolean(s.approvedManifest) })
          : await emit("ask", { question: String(args.question ?? ""), options: (args.options as string[]) ?? [], status: "pending" });
        waiting = { callId: call.call_id, name: call.name === "update_manifest" ? "propose_plan" : call.name, args: { __eventId: ev.id } };
        continue;
      }
      if (call.name === "build") trackBuild(s, r);
      if (call.name === "escalate") {
        await escalate(ctx, s, emit, {
          trigger: String(args.trigger), severity: String(args.severity) as "low" | "medium" | "high",
          problemSummary: String(args.summary ?? ""), needed: { detail: String(args.needed ?? "") },
        });
        stop = true;
      }
      results.push({ call_id: call.call_id, output: JSON.stringify(r.output ?? null) });
      await logEvent(s.id, "tool_result", { name: call.name, callId: call.call_id, ok: (r.output as { ok?: boolean } | null)?.ok !== false });
    }

    const writes = calls.filter((c) => c.name === "write_file").length;
    if (writes) await emit("step", { label: writes === 1 ? "Updated the app" : `Wrote the app (${writes} parts)`, tool: "write_file", status: "ok" });

    if (waiting) {
      p.waiting = waiting; p.results = results;
      return; // wait for the builder (approve / answer)
    }
    input = results.map((r) => ({ type: "function_call_output" as const, call_id: r.call_id, output: r.output }));
    if (stop) { p.pendingInput = input; return; }

    // Stuck monitor, agent side (rules).
    if (s.buildFailStreak >= MAX_BUILD_FAILS) { await escalate(ctx, s, emit, { trigger: "build_failures", severity: "high" }, input); return; }
    if (splitSig(s.lastErrorSig)[0] >= 3) { await escalate(ctx, s, emit, { trigger: "repeated_error", severity: "high" }, input); return; }
    if (s.turnsSincePreview >= HARD_NO_PREVIEW && s.approvedManifest) { await escalate(ctx, s, emit, { trigger: "no_preview_progress", severity: "medium" }, input); return; }
    if (s.buildFailStreak === SOFT_BUILD_FAILS || splitSig(s.lastErrorSig)[0] === 2) {
      input.push({ role: "developer", content: "Stuck check: the same build problems keep coming back. Step back, simplify the code (fewer files, simpler types), and if a feature is the cause, drop it and use ask_user to offer the builder a smaller version." });
    } else if (s.turnsSincePreview === SOFT_NO_PREVIEW && s.approvedManifest) {
      input.push({ role: "developer", content: "Progress check: no successful build for a while. Get a simple version building now, then improve it." });
    }
  }
  await emit("notice", { text: "Paused after a lot of steps. Press Continue to keep going." });
  p.pendingInput = input;
}


function trackBuild(s: Session, r: { buildOk?: boolean; buildError?: string }) {
  if (r.buildOk) { s.buildFailStreak = 0; s.lastErrorSig = null; s.turnsSincePreview = 0; s.pending.frustration = 0; return; }
  s.buildFailStreak++;
  const sig = (r.buildError ?? "").split("\n")[0].replace(/\d+/g, "#").slice(0, 160);
  const [count, prev] = splitSig(s.lastErrorSig);
  s.lastErrorSig = `${prev === sig ? count + 1 : 1}|${sig}`;
}
/** lastErrorSig = "<times seen in a row>|<error signature>" */
function splitSig(v: string | null): [number, string] {
  if (!v) return [0, ""];
  const i = v.indexOf("|");
  return [Number(v.slice(0, i)), v.slice(i + 1)];
}

function summarizeArgs(name: string, args: Record<string, unknown>) {
  if (name === "write_file") return { path: args.path, bytes: String(args.content ?? "").length };
  const s = JSON.stringify(args);
  return s.length > 2000 ? { truncated: s.slice(0, 2000) } : args;
}

// ── Escalations ──────────────────────────────────────────────────────────
type EscalationOpts = { trigger: string; severity: "low" | "medium" | "high"; problemSummary?: string; needed?: Record<string, unknown> };

const MESSAGES: Record<string, string> = {
  user_requested: "I've looped in the Patty team. They have this conversation and your draft, and will follow up with you.",
  user_frustration: "Sorry this has been a struggle. I've looped in the Patty team with this conversation and your draft; they'll follow up.",
  build_failures: "I couldn't get this version working after several tries, so I've looped in the Patty team. Your draft is saved and they'll pick it up from here.",
  repeated_error: "I keep hitting the same problem, so I've looped in the Patty team. Your draft is saved and they'll pick it up from here.",
  no_preview_progress: "This is taking too long without a working preview, so I've looped in the Patty team. Your draft is saved.",
  budget_exceeded: "This build has used up its working budget, so I've handed it to the Patty team. Your draft is saved.",
};

async function escalate(ctx: Ctx, s: Session, emit: Emit, o: EscalationOpts, openInput?: ResponseInputItem[]) {
  let { problemSummary, needed, severity } = o;
  if (!problemSummary) {
    const w = await escalationWriter(s);
    problemSummary = w.problem_summary; severity = w.severity; needed = { [w.needed_kind]: w.needed_detail };
  }
  const id = await writeEscalation(ctx, s, { ...o, severity, problemSummary, needed });
  s.state = "escalated";
  if (openInput?.length) s.pending.pendingInput = openInput.filter((x) => (x as { type?: string }).type === "function_call_output");
  await emit("escalation", { id, trigger: o.trigger, severity, summary: problemSummary, message: MESSAGES[o.trigger] ?? "I've looped in the Patty team. They'll follow up with you." });
}

/** Escalation writer: one stateless call over the session log → summary, what's needed, severity. */
async function escalationWriter(s: Session): Promise<{ problem_summary: string; severity: "low" | "medium" | "high"; needed_kind: string; needed_detail: string }> {
  const events = await recentEvents(s.id, 40);
  const log = events.map((e) => `${e.type}: ${JSON.stringify(e.payload).slice(0, 400)}`).join("\n");
  try {
    return await fastJson({
      name: "escalation",
      system: "You write hand-off notes for engineers who support a no-code mini-app builder. Given the builder's request and the session log, write problem_summary (2-3 plain sentences: what was being built, what blocks it), needed_kind and needed_detail (what would unblock it), and severity (low = feature request, medium = user blocked with a workaround, high = user blocked).",
      input: `Request: ${s.userRequest}\n\nSession log (oldest first):\n${log}`,
      schema: {
        type: "object", additionalProperties: false, required: ["problem_summary", "severity", "needed_kind", "needed_detail"],
        properties: {
          problem_summary: { type: "string" }, severity: { type: "string", enum: ["low", "medium", "high"] },
          needed_kind: { type: "string", enum: ["connection", "resource", "write_access", "engineering", "none"] }, needed_detail: { type: "string" },
        },
      },
    });
  } catch {
    const lastErr = [...events].reverse().find((e) => e.type === "step" && (e.payload as { status?: string }).status === "error");
    return { problem_summary: `Builder session for "${s.userRequest.slice(0, 200)}" needs help.${lastErr ? " Last error: " + String((lastErr.payload as { detail?: string }).detail ?? "").slice(0, 300) : ""}`, severity: "medium", needed_kind: "engineering", needed_detail: "Review the session log." };
  }
}

async function writeEscalation(ctx: Ctx, s: Session, o: EscalationOpts & { problemSummary: string }) {
  const events = await recentEvents(s.id, 30);
  const lastErr = [...events].reverse().find((e) => e.type === "step" && (e.payload as { status?: string }).status === "error");
  const [app] = await sql`select draft_version_id from apps where id = ${s.appId}`;
  const [row] = await sql`insert into escalations (tenant_id, tenant_name, user_id, user_email, user_role, app_id, app_version_id, session_id,
      trigger, severity, user_request, problem_summary, last_error, needed, turns, tokens_used)
    values (${ctx.tenantId}, ${ctx.tenant.name}, ${ctx.user.id}, ${ctx.user.email}, ${ctx.role}, ${s.appId}, ${app?.draft_version_id ?? null}, ${s.id},
      ${o.trigger}, ${o.severity}, ${s.userRequest}, ${o.problemSummary}, ${lastErr ? String((lastErr.payload as { detail?: string }).detail ?? "") : null},
      ${o.needed ? j(o.needed as never) : null}, ${s.turns}, ${s.tokens}) returning id`;
  notifyTeam(`[${o.severity}] ${ctx.tenant.name} (${ctx.user.email}) needs help in the app builder: ${o.trigger}. ${o.problemSummary}`);
  return row.id as number;
}

/**
 * Push the hand-off to wherever the team already looks (Slack / Teams incoming webhook), in addition to the inbox at /team.
 * Fire-and-forget: a failed alert never blocks the builder; the escalations row is the source of truth.
 */
function notifyTeam(text: string) {
  const url = process.env.ESCALATION_WEBHOOK_URL;
  if (!url) return;
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: text.slice(0, 1500) }), signal: AbortSignal.timeout(5000) })
    .catch((e) => console.warn("[agent] escalation webhook failed", (e as Error).message));
}

export { latestSession };
