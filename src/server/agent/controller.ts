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
import { catalogGuide } from "../apps/query-catalog";
import { queriesEnabled } from "../apps/queries-flag";
import { TOOL_DEFS, runTool, isBlocking, type Emit } from "./tools";
import { notifyTeam, supersedeDrafts } from "./tickets";
import { latestSession, createSession, saveSession, acquireLock, releaseLock, logEvent, updateEvent, recentEvents, type Session } from "./session";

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
/**
 * Time budget for one HTTP request. The host stops the function at REQUEST_LIMIT_MS (the route's maxDuration; 300 s on
 * Vercel Hobby), so a long build is spread over several requests: no new model turn starts after NEW_TURN_CUTOFF_MS, a
 * turn still running at TURN_DEADLINE_MS is stopped, and in both cases the request ends with `done { resume: true }` so
 * the builder page sends Continue by itself. The session is saved before every turn, so even a hard kill loses one turn at most.
 */
export const REQUEST_LIMIT_MS = 300_000;
// The two env overrides exist to exercise pause-and-resume locally with short limits (e.g. 20 and 45).
const NEW_TURN_CUTOFF_MS = Number(process.env.AGENT_TURN_CUTOFF_S) * 1000 || 170_000;
const TURN_DEADLINE_MS = Number(process.env.AGENT_TURN_DEADLINE_S) * 1000 || 275_000;
const MAX_BUILD_FAILS = 5; // "up to 5 fix attempts → escalate"
const SOFT_BUILD_FAILS = 3;
const SOFT_NO_PREVIEW = 8, HARD_NO_PREVIEW = 14;
const MAX_AUTO_FIXES = 2; // preview crashed → automatic fix attempts

/**
 * Frustration, not bug reports: "the map doesn't work on my phone" is normal feedback and goes to the agent.
 * Two of these without a working build in between hands off to the team; a passing build clears the count.
 */
const FRUSTRATED = /\b(this|it) (still )?(isn'?t|is not|doesn'?t|does not) work(ing)?\b(?! (on|in|when|if|for|with))|nothing works|still broken|useless|frustrat|give up|giving up|this sucks|waste of (my )?time|fed up/i;

/**
 * What the builder is doing right now, in the builder's words. Sent to the page as it happens and never saved:
 * it only fills the silence while the model writes a long tool call or a build runs.
 */
const TOOL_STATUS: Record<string, string> = {
  get_schema: "Looking at your data", list_connections: "Checking your connections", ask_user: "Writing a question for you",
  list_files: "Reviewing the app", read_file: "Reviewing the app", delete_file: "Tidying the app",
  propose_plan: "Drafting the plan", update_manifest: "Updating the plan", check_query: "Checking a data query",
  write_file: "Writing the app", build: "Building the preview", request_connection: "Setting up a connection", escalate: "Writing up what's needed",
};
const status = (send: Send, label: string) => send({ type: "status", payload: { label } });

/** Per-request run state: when the request started, and whether it stopped only because it ran out of time. */
type Run = { t0: number; resume: boolean };

export async function runAgent(ctx: Ctx, appId: number, action: Action, send: Send) {
  if (ctx.role !== "corporate") throw new Error("Only corporate can build apps.");
  const run: Run = { t0: Date.now(), resume: false };
  let session = await latestSession(ctx.tenantId, appId);
  if (!session) session = await createSession(ctx.tenantId, appId, ctx.user.id);
  if (!(await acquireLock(session.id, REQUEST_LIMIT_MS))) {
    send({ type: "done", payload: { state: session.state, locked: true } });
    return;
  }
  // Read again now that we hold the lock: an earlier request may have saved between our read and the lock.
  session = (await latestSession(ctx.tenantId, appId)) ?? session;
  const s = session;
  const emit: Emit = async (type, payload) => {
    const r = await logEvent(s.id, type, payload);
    send({ type, id: r.id, payload });
    return r;
  };
  try {
    await handle(ctx, s, action, emit, send, run);
  } catch (e) {
    console.error("[agent]", e);
    await emit("error", { message: friendlyError(e) });
  } finally {
    await saveSession(s);
    await releaseLock(s.id);
    send({ type: "done", payload: { state: s.state, resume: run.resume } });
  }
}

function friendlyError(e: unknown): string {
  const msg = (e as Error)?.message ?? String(e);
  if (/OPENAI_API_KEY/.test(msg)) return "The app builder isn't set up yet: add OPENAI_API_KEY to .env and restart.";
  if (/401|invalid api key|Incorrect API key/i.test(msg)) return "OpenAI rejected the API key. Check OPENAI_API_KEY in .env.";
  if (/429|rate limit/i.test(msg)) return "OpenAI is rate-limiting us. Wait a minute and press Continue.";
  // The raw error (file paths, stack text) is in the server log; the builder only needs to know what to do next.
  return "Something went wrong on our side while building. Press Continue to try again; if it keeps happening, ask for a person and the Patty team will take a look.";
}

async function handle(ctx: Ctx, s: Session, action: Action, emit: Emit, send: Send, run: Run) {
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
        status(send, "Reading your request");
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
    // Resuming a paused or interrupted request just sends what was left unsent; only a cold Continue needs a nudge.
    input = p.pendingInput?.length ? [] : [{ role: "developer", content: "Continue where you left off. If the app isn't building yet, finish it and call build." }];
  }
  if (action.kind !== "preview_error") p.autoFixes = 0;

  await loop(ctx, s, input, emit, send, run);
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
type Intake = { fit: "fits" | "missing_connection" | "missing_resource" | "needs_write_access" | "not_a_mini_app"; needs_connections: string[]; needs_resources: string[]; reason: string; smaller_alternative: string;
  /** The missing piece is the heart of the request: nothing that answers it can be built until the platform has it. */
  blocked: boolean };

/** The intake check itself: one model call, no side effects. */
export function classifyRequest(text: string): Promise<Intake> {
  return fastJson<Intake>({
    name: "intake",
    system: `You screen requests for a restaurant platform's mini-app builder. A mini app is a small React tool (one screen) that can: read the organization's platform data (read-only resources: ${RESOURCES.join(", ")}${queriesEnabled() ? `; and when those are not enough, its own read-only queries (joins and groupings by any column, e.g. by hour of day, by item, by employee) over these tables:\n${catalogGuide()}\n` : ""}), store its own records (simple collections), call these outside services through a proxy: ${Object.entries(PROVIDERS).map(([id, p]) => `${id} (${p.description})`).join("; ")}, and call an AI text model. It cannot: write to core platform data (orders, menus, purchase orders, schedules, payroll), run server code or scheduled/background jobs, call services not in the list (e.g. Toast POS, Yelp API, payroll systems), send emails/SMS, or be a large system.
Classify the request:
- fits: can be built with the above.
- missing_connection: needs an outside service that is NOT in the list above (put it in needs_connections). A service in the list is never missing, even if it isn't connected yet or needs another listed service: the builder connects those during the build, so that request fits. A partial version may still be buildable.
- missing_resource: needs platform data ${queriesEnabled() ? "that is in neither the resources nor any column of the tables above (a different grouping or join of data that IS there fits)" : "not in the resources"} (put it in needs_resources).
- needs_write_access: needs writes to core data or server/scheduled code.
- not_a_mini_app: an unreasonable request that gets rejected outright: not a restaurant tool at all, or far too large to be one small tool (e.g. "build a version of Linux", "build a full POS", "write my essay"). Use this only when the request is clearly off; a real restaurant tool that is merely missing a service or data is one of the classes above.
reason: one plain sentence addressed to the requester, naming what is missing. smaller_alternative: one sentence describing a mini app that could be built instead (empty if fits).
blocked: for the three "missing"/"needs" classes, is the missing piece the heart of the request? true when what the person asked to see or do depends on it, so that without it the app could not answer their question from the platform's own data (e.g. an inventory checker when the platform has no stock counts; a tool whose whole purpose is to change core data). Having people type the missing data in by hand does not count as building it. false when the main thing they asked for works without it and only a side feature is left out (e.g. a review dashboard that would also send a text message). Always false for fits and not_a_mini_app.`,
    input: text,
    schema: {
      type: "object", additionalProperties: false,
      required: ["fit", "needs_connections", "needs_resources", "reason", "smaller_alternative", "blocked"],
      properties: {
        fit: { type: "string", enum: ["fits", "missing_connection", "missing_resource", "needs_write_access", "not_a_mini_app"] },
        needs_connections: { type: "array", items: { type: "string" } },
        needs_resources: { type: "array", items: { type: "string" } },
        reason: { type: "string" }, smaller_alternative: { type: "string" },
        blocked: { type: "boolean" },
      },
    },
  });
}

async function intake(ctx: Ctx, s: Session, text: string, emit: Emit): Promise<{ proceed: boolean; note: string }> {
  s.state = "intake";
  let r: Intake;
  try {
    r = await classifyRequest(text);
  } catch (e) {
    console.warn("[agent] intake classifier failed, proceeding", e);
    return { proceed: true, note: "Intake check unavailable; judge scope yourself." };
  }
  // Guard against a false alarm: if everything it calls "missing" is in fact in our catalog, the request fits.
  if (r.fit === "missing_connection" && r.needs_connections.length && r.needs_connections.every(inCatalog)) {
    r = { ...r, fit: "fits", needs_connections: [], smaller_alternative: "", blocked: false };
  }
  await logEvent(s.id, "intake_result", { ...r, request: text });
  if (r.fit === "fits") { s.state = "clarifying"; return { proceed: true, note: "Intake: fits the mini-app contract." }; }

  if (r.fit === "not_a_mini_app") {
    // Unreasonable asks ("build Linux") are simply turned down: no plan, no agent run, no hand-off to the Patty team.
    // The decision stays in the session log (intake_result) for audit. The next message starts a fresh intake.
    await emit("intake", { fit: r.fit, reason: r.reason });
    await emit("assistant_text", { text: `I can't build that. ${r.reason}\n\nThis builder makes small tools for running your restaurants, such as calculators, trackers, reports and maps built on your sales, reviews, menu, purchasing and labor data. Tell me about one of those and I'll get started.` });
    s.state = "intake";
    s.userRequest = ""; // the rejected text is not this app's request
    return { proceed: false, note: "" };
  }
  // Something is missing: show the builder a ticket about the gap (sent to the Patty team only if they choose).
  // If the gap is the heart of the request, stop there; otherwise build what's possible.
  const trigger = r.fit === "needs_write_access" ? "needs_write_access" : r.fit;
  const needed = r.fit === "missing_connection" ? { connections: r.needs_connections } : r.fit === "missing_resource" ? { resources: r.needs_resources } : { write_access: true };
  const severity = r.fit === "needs_write_access" ? "medium" : "low";
  const missing = r.fit === "missing_connection" ? r.needs_connections : r.fit === "missing_resource" ? r.needs_resources : ["A way to change core platform data or run scheduled work"];
  await supersedeDrafts(s.id);
  const id = await writeEscalation(ctx, s, { trigger, severity, problemSummary: r.reason, needed }, "draft");
  await emit("escalation", {
    id, trigger, severity, status: "draft", wants: text, blocker: r.reason,
    needed: missing.join(", "), neededList: missing,
    message: r.blocked
      ? "I can't build this yet: it depends on something the platform doesn't have. I've written up a ticket asking the Patty team for it."
      : "Part of this needs something the platform doesn't offer yet, so I've written up a ticket asking the Patty team for it. I'll build what's possible in the meantime.",
  });
  if (r.blocked) {
    // No plan, no questions, no agent run. The next message starts a fresh intake, so they can ask for something else.
    await emit("assistant_text", { text: `I've stopped here, because without that this app can't do what you asked. Send the ticket above if you want the Patty team to add it.${r.smaller_alternative ? `\n\nIf a smaller version would still help, tell me and I'll build it: ${r.smaller_alternative}` : ""}` });
    s.state = "intake";
    return { proceed: false, note: "" };
  }
  s.state = "clarifying";
  return {
    proceed: true,
    note: `Intake check: ${r.fit}. ${r.reason} The builder now sees a help ticket about the missing piece and chooses whether to send it to the Patty team; it has not been sent. Build the closest version that IS possible (${r.smaller_alternative || "read-only / available data only"}). Before your first question or plan, tell the builder in one or two plain sentences what is left out and what you will build instead, and that they can send the ticket above to ask the team for it.`,
  };
}

/** Does this service name (as the classifier wrote it) refer to a connection we offer? */
function inCatalog(name: string) {
  const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
  const n = norm(name);
  if (n.length < 3) return false;
  return Object.entries(PROVIDERS).some(([id, p]) => {
    const names = [norm(id), norm(p.label), norm(p.label.split("(")[0])];
    return names.some((x) => x.includes(n) || n.includes(x));
  });
}

// ── Builder agent loop ───────────────────────────────────────────────────
async function loop(ctx: Ctx, s: Session, input: ResponseInputItem[], emit: Emit, send: Send, run: Run) {
  const p = s.pending;
  // Tool outputs owed to the model go first: a closed card, then whatever a paused or killed request left unsent.
  if (p.pendingInput) { input = [...p.pendingInput, ...input]; p.pendingInput = undefined; }
  if (p.closing) { input = [...p.closing, ...input]; p.closing = undefined; }
  if (s.state === "intake") s.state = "clarifying";

  for (let i = 0; i < MAX_TURNS_PER_REQUEST; i++) {
    if (s.turns >= MAX_SESSION_TURNS || s.tokens >= MAX_SESSION_TOKENS) {
      await escalate(ctx, s, emit, { trigger: "budget_exceeded", severity: "medium" }, input);
      return;
    }
    if (Date.now() - run.t0 > NEW_TURN_CUTOFF_MS) {
      // Out of time for this request: stop here and let the page continue in a new one.
      p.pendingInput = input;
      run.resume = true;
      return;
    }
    // Checkpoint: files, counters and exactly what the next model call will send. If the function dies during the
    // turn, the next request repeats this turn from here instead of losing the build.
    p.pendingInput = input;
    await saveSession(s);

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), Math.max(10_000, TURN_DEADLINE_MS - (Date.now() - run.t0)));
    let streamedText = "";
    let res;
    status(send, "Thinking");
    try {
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
      }, { signal: abort.signal });
      stream.on("response.output_text.delta", (e) => { streamedText += e.delta; send({ type: "text_delta", payload: { delta: e.delta } }); });
      stream.on("response.output_item.added", (e) => { if (e.item.type === "function_call") status(send, TOOL_STATUS[e.item.name] ?? "Looking things up"); });
      res = await stream.finalResponse();
    } catch (e) {
      if (!abort.signal.aborted) throw e;
      // The turn ran too long and was stopped. The checkpoint above still holds, so the turn can simply be repeated.
      if (streamedText) send({ type: "text_reset", payload: {} });
      await logEvent(s.id, "turn_timeout", { afterMs: Date.now() - run.t0 });
      p.turnTimeouts = (p.turnTimeouts ?? 0) + 1;
      if (p.turnTimeouts >= 2) {
        p.turnTimeouts = 0;
        await emit("error", { message: "One step kept taking too long, so I stopped. Press Continue to try again, or ask for a smaller change." });
        return;
      }
      p.pendingInput = [...input, { role: "developer", content: "Your last step took too long and was stopped before it finished. Work in smaller steps: one file per write_file call, and keep each file short." }];
      run.resume = true;
      return;
    } finally {
      clearTimeout(timer);
    }
    p.turnTimeouts = 0;
    p.pendingInput = undefined; // sent: from here the chain continues from res.id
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

/** Why the ticket card appeared, in the builder's terms. The card itself asks them to check it and send it. */
const MESSAGES: Record<string, string> = {
  user_requested: "You asked for a person, so I've written up a ticket for the Patty team.",
  user_frustration: "Sorry this has been a struggle. I think a person on the Patty team should take a look, so I've written up a ticket for them.",
  build_failures: "I couldn't get this version working after several tries, so I've written up a ticket for the Patty team.",
  repeated_error: "I keep hitting the same problem, so I've written up a ticket for the Patty team.",
  no_preview_progress: "This is taking too long without a working preview, so I've written up a ticket for the Patty team.",
  budget_exceeded: "This build has used up its working budget, so I've written up a ticket for the Patty team.",
};

/**
 * Hand-off with consent: write the ticket as a draft and show it to the builder as a card (what they want, what's
 * blocking). The Patty team only gets it once the builder presses Send on the card (see tickets.ts).
 */
async function escalate(ctx: Ctx, s: Session, emit: Emit, o: EscalationOpts, openInput?: ResponseInputItem[]) {
  let { problemSummary, needed, severity } = o;
  if (!problemSummary) {
    const w = await escalationWriter(s);
    problemSummary = w.problem_summary; severity = w.severity; needed = w.needed_kind === "none" ? undefined : { [w.needed_kind]: w.needed_detail };
  }
  await supersedeDrafts(s.id);
  const id = await writeEscalation(ctx, s, { ...o, severity, problemSummary, needed }, "draft");
  s.state = "escalated";
  if (openInput?.length) s.pending.pendingInput = openInput.filter((x) => (x as { type?: string }).type === "function_call_output");
  await emit("escalation", {
    id, trigger: o.trigger, severity, status: "draft",
    wants: s.userRequest, blocker: problemSummary,
    needed: Object.values(needed ?? {}).map((v) => (Array.isArray(v) ? v.join(", ") : String(v))).filter((v) => v && v !== "true").join("; "),
    message: MESSAGES[o.trigger] ?? "I think a person on the Patty team should take a look, so I've written up a ticket for them.",
  });
}

/** Escalation writer: one stateless call over the session log → summary, what's needed, severity. */
async function escalationWriter(s: Session): Promise<{ problem_summary: string; severity: "low" | "medium" | "high"; needed_kind: string; needed_detail: string }> {
  const events = await recentEvents(s.id, 40);
  const log = events.map((e) => `${e.type}: ${JSON.stringify(e.payload).slice(0, 400)}`).join("\n");
  try {
    return await fastJson({
      name: "escalation",
      system: "You write hand-off notes for engineers who support a no-code mini-app builder. Given the builder's request and the session log, write problem_summary (2-3 plain sentences: what was being built, what blocks it; the requester reads and can edit this on a help ticket before it is sent, so write it from their side in first person, e.g. 'I'm trying to… It keeps…', with no jargon or file names), needed_kind and needed_detail (what would unblock it), and severity (low = feature request, medium = user blocked with a workaround, high = user blocked).",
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

/** `draft` = a ticket the builder still has to send; `open` = straight to the team (intake's note about a platform gap). */
async function writeEscalation(ctx: Ctx, s: Session, o: EscalationOpts & { problemSummary: string }, status: "open" | "draft" = "open") {
  const events = await recentEvents(s.id, 30);
  const lastErr = [...events].reverse().find((e) => e.type === "step" && (e.payload as { status?: string }).status === "error");
  const [app] = await sql`select draft_version_id from apps where id = ${s.appId}`;
  const [row] = await sql`insert into escalations (tenant_id, tenant_name, user_id, user_email, user_role, app_id, app_version_id, session_id,
      trigger, severity, user_request, problem_summary, last_error, needed, turns, tokens_used, status)
    values (${ctx.tenantId}, ${ctx.tenant.name}, ${ctx.user.id}, ${ctx.user.email}, ${ctx.role}, ${s.appId}, ${app?.draft_version_id ?? null}, ${s.id},
      ${o.trigger}, ${o.severity}, ${s.userRequest}, ${o.problemSummary}, ${lastErr ? String((lastErr.payload as { detail?: string }).detail ?? "") : null},
      ${o.needed ? j(o.needed as never) : null}, ${s.turns}, ${s.tokens}, ${status}) returning id`;
  if (status === "open") notifyTeam(`[${o.severity}] ${ctx.tenant.name} (${ctx.user.email}) needs help in the app builder: ${o.trigger}. ${o.problemSummary}`);
  return row.id as number;
}

export { latestSession };
