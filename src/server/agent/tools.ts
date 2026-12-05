import "server-only";
import type { FunctionTool } from "openai/resources/responses/responses";
import { client as sql } from "@/db";

/** JSON param (the drizzle client passes json values through unserialized, so stringify + cast). */
const j = (v: unknown) => sql`${JSON.stringify(v ?? null)}::jsonb`;
import type { Ctx } from "../context";
import { manifestSchema, RESOURCES, type Manifest } from "../apps/manifest";
import { resources } from "../apps/resources";
import { PROVIDERS, getConnection, managedAvailable } from "../apps/connections";
import { compileApp } from "../apps/compiler";
import { checkQuery } from "../apps/queries";
import { queriesEnabled } from "../apps/queries-flag";
import { getPeriod } from "../period";
import type { QueryDef } from "../apps/query-validate";
import type { Session } from "./session";

/**
 * The builder agent's tools. The agent can only change the app through these: a virtual file system stored in
 * Postgres, the manifest (via plan approval), build, and hand-offs. Nothing here touches core platform data.
 */
export type Emit = (type: string, payload: Record<string, unknown>) => Promise<{ id: number }>;
export type ToolEnv = { ctx: Ctx; session: Session; emit: Emit };
export type ToolResult = { output: unknown; block?: boolean; stop?: boolean; buildOk?: boolean; buildError?: string };

const str = (description: string) => ({ type: "string", description });
const fn = (name: string, description: string, properties: Record<string, unknown>, strict = true): FunctionTool => ({
  type: "function", name, description, strict,
  parameters: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
});

export const TOOL_DEFS: FunctionTool[] = [
  fn("get_schema", "List the platform data resources this tenant has, with fields and a few sample rows (scoped to the builder).", {}),
  fn("list_connections", "List the outside services in the catalog and whether this organization has connected them.", {}),
  {
    type: "function", name: "propose_plan", strict: false,
    description: "Show the builder the plan (a complete manifest) as a plan card and wait for approval or change requests. Required before writing code.",
    parameters: { type: "object", properties: { manifest: { type: "object", description: "The full manifest." } }, required: ["manifest"] },
  },
  {
    type: "function", name: "update_manifest", strict: false,
    description: "Replace the manifest after approval (e.g. new setting or input). If it adds data, collections, connections or AI, or adds or changes a stored query, the builder must approve it again.",
    parameters: { type: "object", properties: { manifest: { type: "object", description: "The full new manifest." } }, required: ["manifest"] },
  },
  // Stored queries are switched on with APP_QUERIES=1 (see queries-flag.ts); without it the agent never hears of them.
  ...(queriesEnabled() ? [{
    type: "function" as const, name: "check_query", strict: false,
    description: "Validate one stored query and try it on the builder's data. Returns the result columns and a few sample rows, or the problems to fix. Call it for every query before putting it in the manifest.",
    parameters: { type: "object", properties: {
      name: { type: "string", description: "snake_case name the app will call" },
      description: { type: "string", description: "Plain words: what it returns" },
      sql: { type: "string", description: "One SELECT over the catalog views, parameters written as :name" },
      params: { type: "array", description: "Declared parameters", items: { type: "object", properties: { name: { type: "string" }, type: { type: "string", enum: ["text", "number", "date", "boolean", "location"] }, required: { type: "boolean" } }, required: ["name", "type"] } },
    }, required: ["name", "description", "sql", "params"] },
  }] : []),
  fn("list_files", "List the app's files with sizes.", {}),
  fn("read_file", "Read one of the app's files.", { path: str("e.g. App.tsx or components/Map.tsx") }),
  fn("write_file", "Create or overwrite a file with its full contents.", { path: str("e.g. App.tsx or components/Map.tsx"), content: str("Full file contents") }),
  fn("delete_file", "Delete one of the app's files.", { path: str("File path") }),
  fn("request_connection", "Ask the builder to connect an outside service. Shows a Connect card; returns status only, never the key.", {
    provider: { type: "string", enum: Object.keys(PROVIDERS), description: "Service id from the catalog" },
    reason: str("One sentence the builder sees: why the app needs it"),
  }),
  fn("build", "Compile the app (import policy, typecheck, bundle, CSS). On success the builder gets a live preview of this version.", {}),
  fn("ask_user", "Ask the builder one short question, ideally multiple choice. Waits for the answer.", {
    question: str("The question"),
    options: { type: "array", items: { type: "string" }, description: "2–4 short answer choices (can be empty for free text)" },
  }),
  fn("escalate", "Draft a help ticket for the Patty team when a legitimate request needs something the platform lacks, you're stuck, or the builder is frustrated and still not getting the app they want. The builder sees the ticket as a card, can add detail, and decides whether to send it. Not for unreasonable requests: refuse those yourself. The app draft stays saved.", {
    trigger: { type: "string", enum: ["missing_connection", "missing_resource", "needs_write_access", "build_failures", "repeated_error", "user_requested", "user_frustration"] },
    summary: str("2–3 plain sentences the builder will read and can edit: what they want and what is blocking it. No jargon, no file names."),
    needed: str("What would unblock it, in plain words, e.g. 'Toast POS connection' or 'payroll data with hourly wages'"),
    severity: { type: "string", enum: ["low", "medium", "high"], description: "low = feature request, medium = blocked with workaround, high = blocked" },
  }),
];

const BLOCKING = new Set(["propose_plan", "ask_user"]);
export const isBlocking = (name: string) => BLOCKING.has(name);

export function validateManifest(raw: unknown): { ok: true; manifest: Manifest } | { ok: false; errors: string[] } {
  const r = manifestSchema.safeParse(raw);
  if (r.success) return { ok: true, manifest: r.data };
  return { ok: false, errors: r.error.issues.slice(0, 20).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`) };
}

/** Does `next` reach further than what the builder approved? (data, collections, connections, AI) */
export function widens(approved: Manifest | null, next: Manifest): boolean {
  if (!approved) return true;
  const sub = (a: string[], b: string[]) => a.every((x) => b.includes(x));
  return !sub(next.data, approved.data) || !sub(next.connections, approved.connections) || (next.ai && !approved.ai)
    || !sub(next.collections.map((c) => c.name), approved.collections.map((c) => c.name))
    // Any change to who may write a collection goes back to the builder.
    || next.collections.some((c) => JSON.stringify(c.access) !== JSON.stringify(approved.collections.find((a) => a.name === c.name)?.access))
    // A new stored query, or different SQL or parameters under an approved name, reads data the builder hasn't seen.
    || next.queries.some((q) => {
      const a = (approved.queries ?? []).find((x) => x.name === q.name);
      return !a || a.sql !== q.sql || JSON.stringify(a.params) !== JSON.stringify(q.params);
    });
}

const clip = (v: unknown, n = 600) => { const s = JSON.stringify(v); return s.length > n ? JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "string" && x.length > 120 ? x.slice(0, 120) + "…" : x))) : v; };

export async function runTool(name: string, args: Record<string, unknown>, env: ToolEnv): Promise<ToolResult> {
  const { ctx, session, emit } = env;
  switch (name) {
    case "get_schema": {
      const out: Record<string, unknown> = { note: "Field types are in the SDK types (Resources). Sample rows are from this organization, scoped to the builder." };
      for (const r of ["locations", ...RESOURCES.filter((x) => x !== "locations")]) {
        try {
          const rows = await resources[r](ctx, { limit: 3 });
          out[r] = { sampleRows: rows.slice(0, 3).map((x) => clip(x)), totalSampled: rows.length };
        } catch (e) { out[r] = { error: (e as Error).message }; }
      }
      await emit("step", { label: "Looked at your platform data", tool: name, status: "ok" });
      return { output: out };
    }
    case "list_connections": {
      const list = await Promise.all(Object.entries(PROVIDERS).map(async ([id, p]) => {
        const c = await getConnection(ctx.tenantId, id);
        return { provider: id, label: p.label, provides: p.description, connected: Boolean(c), mode: c?.mode ?? null, platformKeyAvailable: managedAvailable(id) };
      }));
      return { output: { catalog: list, note: "Only these services exist. Anything else needs an escalation (missing_connection)." } };
    }
    case "propose_plan":
    case "update_manifest": {
      const v = validateManifest(args.manifest);
      if (!v.ok) return { output: { ok: false, errors: v.errors, hint: "Fix these and call the tool again." } };
      // Every stored query is checked against the database before a plan that contains it can be saved.
      if (v.manifest.queries.length) {
        if (!queriesEnabled()) return { output: { ok: false, errors: ["Stored queries aren't available. Use the resources in \"data\" and remove \"queries\"."] } };
        const { asOf } = await getPeriod();
        const problems: string[] = [];
        for (const q of v.manifest.queries) {
          const c = await checkQuery(ctx, q as QueryDef, asOf);
          if (!c.ok) problems.push(...c.errors.map((e) => `queries.${q.name}: ${e}`));
        }
        if (problems.length) return { output: { ok: false, errors: problems, hint: "Fix these queries (use check_query to try them) and call the tool again." } };
      }
      if (name === "update_manifest" && session.approvedManifest && !widens(session.approvedManifest, v.manifest)) {
        session.manifest = v.manifest; session.approvedManifest = v.manifest; session.dirty = true;
        await emit("step", { label: "Updated the plan", tool: name, status: "ok" });
        return { output: { ok: true, approved: true, note: "No new access, so no approval needed. Build to apply." } };
      }
      session.manifest = v.manifest;
      session.state = "awaiting_approval";
      return { output: null, block: true };
    }
    case "check_query": {
      if (!queriesEnabled()) return { output: { error: "Stored queries aren't available." } };
      const params = Array.isArray(args.params) ? args.params : [];
      const def = { name: String(args.name ?? "query"), description: String(args.description ?? ""), sql: String(args.sql ?? ""), params } as QueryDef;
      const { asOf } = await getPeriod();
      const c = await checkQuery(ctx, def, asOf);
      await emit("step", { label: c.ok ? `Checked a data query (${def.name})` : `A data query needs fixing (${def.name})`, tool: name, status: c.ok ? "ok" : "error" });
      return { output: c.ok ? { ok: true, columns: c.columns, sampleRows: c.sampleRows.map((r) => clip(r)), rowsInTrial: c.rowCount, triedWith: c.triedWith, note: "Add it to \"queries\" in the manifest exactly as checked." } : { ok: false, errors: c.errors } };
    }
    case "list_files":
      return { output: Object.entries(session.files).map(([p, c]) => ({ path: p, bytes: c.length })) };
    case "read_file": {
      const p = String(args.path);
      return { output: p in session.files ? session.files[p] : { error: `No file "${p}". Files: ${Object.keys(session.files).join(", ") || "none"}` } };
    }
    case "write_file": {
      const p = String(args.path).replace(/\\/g, "/").replace(/^\.?\//, "").replace(/^src\//, "");
      session.files = { ...session.files, [p]: String(args.content ?? "") };
      session.dirty = true;
      return { output: { ok: true, path: p, bytes: String(args.content ?? "").length } };
    }
    case "delete_file": {
      const p = String(args.path);
      const { [p]: _gone, ...rest } = session.files;
      session.files = rest; session.dirty = true;
      return { output: { ok: true } };
    }
    case "request_connection": {
      const provider = String(args.provider);
      const p = PROVIDERS[provider];
      if (!p) return { output: { status: "not_available", note: "Not in the catalog. Escalate with trigger missing_connection." } };
      const c = await getConnection(ctx.tenantId, provider);
      if (c) {
        await emit("step", { label: `${p.label} is already connected`, tool: name, status: "ok" });
        return { output: { status: "connected" } };
      }
      // Platform-provided capabilities have no key for the builder to enter, so there is no Connect card to show.
      if (p.keyOwner === "platform") return { output: { status: "not_switched_on", note: `${p.label} is provided by the platform and isn't switched on yet. Keep building: the preview returns sample data with \`_mock: true\`. Tell the builder the app will use sample menus until the Patty team switches it on.` } };
      await emit("connect", { provider, label: p.label, reason: String(args.reason ?? ""), managedAvailable: managedAvailable(provider) });
      return { output: { status: "not_connected", note: "The builder now sees a Connect card. Keep building: until it's connected, platform.fetch in the preview returns sample data with `_mock: true`." } };
    }
    case "build": {
      if (!session.approvedManifest) return { output: { ok: false, errors: ["The plan isn't approved yet. Call propose_plan first."] } };
      if (!session.files["App.tsx"]) return { output: { ok: false, errors: ["Missing App.tsx."] } };
      const started = Date.now();
      const built = await compileApp(session.files);
      if (!built.ok) {
        await emit("step", { label: `Build found ${built.errors.length} problem${built.errors.length === 1 ? "" : "s"}, fixing`, tool: name, status: "error", detail: built.errors.slice(0, 5).join("\n") });
        return { output: { ok: false, errors: built.errors }, buildOk: false, buildError: built.errors.join("\n") };
      }
      const m = session.approvedManifest;
      const [{ n }] = await sql`select coalesce(max(number), 0)::int + 1 as n from app_versions where app_id = ${session.appId}`;
      const [v] = await sql`insert into app_versions (tenant_id, app_id, number, files, manifest, bundle_js, bundle_css, status, notes, created_by)
        values (${session.tenantId}, ${session.appId}, ${n}, ${j(session.files)}, ${j(m as never)}, ${built.js}, ${built.css}, 'ready', 'Built by the app builder', ${ctx.user.id}) returning id`;
      await sql`update apps set draft_version_id = ${v.id}, updated_at = now(),
        name = case when status = 'draft' then ${m.name} else name end,
        summary = case when status = 'draft' then ${m.summary} else summary end,
        icon = case when status = 'draft' then ${m.icon} else icon end
        where id = ${session.appId}`;
      session.dirty = false;
      session.state = "preview";
      await emit("preview", { versionId: v.id, number: n, ms: Date.now() - started });
      return { output: { ok: true, version: n, note: "Build passed. The builder sees the live preview now." }, buildOk: true };
    }
    case "ask_user":
      session.state = "clarifying";
      return { output: null, block: true };
    case "escalate":
      return { output: { ok: true, note: "The builder now sees the ticket as a card and chooses whether to send it to the Patty team. It is not sent yet. Stop here." }, stop: true };
    default:
      return { output: { error: `Unknown tool "${name}".` } };
  }
}
