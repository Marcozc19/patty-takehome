import "server-only";
import { client as sql } from "@/db";
import type { Ctx } from "../context";
import { GatewayError } from "./resources";
import { API_SCHEMA, READER_ROLE } from "./query-catalog";
import { compileQuery, validateQuery, type QueryDef, type QueryParam } from "./query-validate";

/**
 * Runs an app's stored queries. The SQL was written by the builder agent at build time and saved with the app version;
 * at run time the app only names a query and passes values.
 *
 * Every run, in one short transaction:
 *   1. validate the SQL again (query-validate.ts) and check the values against the declared parameters
 *   2. make the transaction read-only, with a time limit, and say who is asking (tenant, locations, role)
 *   3. step down to the `app_reader` role, which can read the catalog views and nothing else
 *   4. run the query with the values bound as parameters, under a row cap
 * The views filter rows by what step 2 set, so the query text can't widen what the user sees.
 */
export const MAX_ROWS = 2000;
const TIMEOUT_MS = 5000;
/** Planner cost above which a query is refused at build time (a scan of every order line is about 6,000). */
const MAX_COST = 250_000;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Check the values an app passed against the query's declared parameters, in the order the SQL uses them. */
function bind(ctx: Ctx, q: QueryDef, order: string[], args: Record<string, unknown>): (string | number | boolean | null)[] {
  for (const k of Object.keys(args ?? {})) if (!q.params.some((p) => p.name === k)) throw new GatewayError(`Query "${q.name}" has no parameter "${k}".`);
  return order.map((name) => {
    const p = q.params.find((x) => x.name === name) as QueryParam;
    const v = args?.[name];
    if (v === undefined || v === null || v === "") {
      if (p.required !== false) throw new GatewayError(`Query "${q.name}" needs a value for "${name}".`);
      return null;
    }
    switch (p.type) {
      case "date":
        if (typeof v !== "string" || !DATE.test(v) || Number.isNaN(Date.parse(v))) throw new GatewayError(`"${name}" must be a date like 2026-11-30.`);
        return v;
      case "number": {
        const n = typeof v === "number" ? v : Number(v);
        if (!Number.isFinite(n)) throw new GatewayError(`"${name}" must be a number.`);
        return n;
      }
      case "boolean":
        if (typeof v !== "boolean") throw new GatewayError(`"${name}" must be true or false.`);
        return v;
      case "location": {
        const id = Number(v);
        // The views would return nothing for another restaurant anyway; saying so is clearer than an empty result.
        if (!Number.isInteger(id) || !ctx.locationIds.includes(id)) throw new GatewayError(`Location ${String(v)} is not available to this user.`);
        return id;
      }
      default:
        if (typeof v !== "string" || v.length > 500) throw new GatewayError(`"${name}" must be text (max 500 characters).`);
        return v;
    }
  });
}

type Row = Record<string, unknown>;
/** Run `work` as the restricted reader, scoped to this user, read-only and time-limited. */
async function asReader<T>(ctx: Ctx, work: (tx: typeof sql) => Promise<T>): Promise<T> {
  return sql.begin(async (tx) => {
    // One statement: who is asking, the limits, then the step down to the reader role (last, so the rest still applies).
    await tx`select set_config('app.tenant_id', ${String(ctx.tenantId)}, true), set_config('app.location_ids', ${ctx.locationIds.join(",")}, true),
                    set_config('app.role', ${ctx.role}, true), set_config('statement_timeout', ${String(TIMEOUT_MS)}, true),
                    set_config('search_path', ${API_SCHEMA}, true), set_config('transaction_read_only', 'on', true), set_config('role', ${READER_ROLE}, true)`;
    return work(tx as unknown as typeof sql);
  }) as Promise<T>;
}

/** Postgres sends counts and decimals as text; apps expect numbers. Dates become ISO text when the result is sent. */
function tidy(rows: Row[], columns: { name: string; type: number }[]): Row[] {
  const numeric = columns.filter((c) => c.type === 20 || c.type === 1700).map((c) => c.name);
  if (!numeric.length) return rows.map((r) => ({ ...r }));
  return rows.map((r) => { const o: Row = { ...r }; for (const k of numeric) if (typeof o[k] === "string") o[k] = Number(o[k]); return o; });
}

const friendly = (e: unknown): string => {
  const msg = (e as Error).message ?? String(e);
  if (/statement timeout/i.test(msg)) return `The query took longer than ${TIMEOUT_MS / 1000} seconds. Narrow it (a shorter date range, or sales_daily instead of orders).`;
  if (/permission denied/i.test(msg)) return "The query tried to read something outside the data catalog.";
  return msg;
};

/** Run a stored query for this user. Called by the gateway for `platform.data.run(name, params)`. */
export async function runQuery(ctx: Ctx, q: QueryDef, args: Record<string, unknown>): Promise<Row[]> {
  const v = validateQuery(q);
  if (!v.ok) throw new GatewayError(`Query "${q.name}" was refused: ${v.errors[0]}`);
  const { text, order } = compileQuery(q, v.tokens);
  const values = bind(ctx, q, order, args ?? {});
  try {
    const res = await asReader(ctx, (tx) => tx.unsafe(`select * from (${text}) app_q limit ${MAX_ROWS}`, values as never[]));
    return tidy(res as unknown as Row[], (res as unknown as { columns: { name: string; type: number }[] }).columns ?? []);
  } catch (e) {
    if (e instanceof GatewayError) throw e;
    throw new GatewayError(`Query "${q.name}" failed: ${friendly(e)}`);
  }
}

/** A stand-in value per parameter so a query can be planned and tried at build time. */
function sampleArgs(ctx: Ctx, q: QueryDef, asOf: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of q.params) {
    const n = p.name.toLowerCase();
    out[p.name] = p.type === "date" ? (/(from|start|since|begin)/.test(n) ? shift(asOf, -27) : asOf)
      : p.type === "number" ? (/(rating|stars)/.test(n) ? 5 : 10) : p.type === "boolean" ? true : p.type === "location" ? ctx.locationIds[0]
      // Not "": an empty text value counts as "not given", which would refuse every required text parameter.
      : "sample";
  }
  return out;
}
const shift = (d: string, days: number) => new Date(Date.parse(d) + days * 86400000).toISOString().slice(0, 10);

export type QueryCheck = { ok: true; columns: string[]; sampleRows: Row[]; rowCount: number; cost: number; triedWith: Record<string, unknown> } | { ok: false; errors: string[] };

/**
 * The full check the builder agent's queries go through before they are saved: the text validator, then the database
 * plans the query as the restricted reader (catches unknown columns, anything outside the catalog, and queries that are
 * too heavy), then a trial run on the builder's own data. Errors come back in words the agent can act on.
 */
export async function checkQuery(ctx: Ctx, q: QueryDef, asOf: string): Promise<QueryCheck> {
  const v = validateQuery(q);
  if (!v.ok) return { ok: false, errors: v.errors };
  const { text, order } = compileQuery(q, v.tokens);
  const triedWith = sampleArgs(ctx, q, asOf);
  let values: (string | number | boolean | null)[];
  try { values = bind(ctx, q, order, triedWith); } catch (e) { return { ok: false, errors: [(e as Error).message] }; }
  try {
    return await asReader(ctx, async (tx) => {
      const plan = await tx.unsafe(`explain (format json) ${text}`, values as never[]);
      const cost = Number((plan[0] as unknown as { "QUERY PLAN": { Plan: { "Total Cost": number } }[] })["QUERY PLAN"][0].Plan["Total Cost"]);
      if (cost > MAX_COST) return { ok: false as const, errors: [`This query is too heavy to run for every user (estimated cost ${Math.round(cost)}, limit ${MAX_COST}). Filter by date, or use sales_daily instead of orders.`] };
      const res = await tx.unsafe(`select * from (${text}) app_q limit 200`, values as never[]);
      const columns = ((res as unknown as { columns: { name: string; type: number }[] }).columns ?? []);
      const names = columns.map((c) => c.name);
      const dup = names.find((n, i) => names.indexOf(n) !== i);
      if (dup) return { ok: false as const, errors: [`Two result columns are both called "${dup}". Give each column its own name with AS.`] };
      if (names.some((n) => n === "?column?")) return { ok: false as const, errors: ["Every result column needs a name. Add AS to computed columns."] };
      const rows = tidy(res as unknown as Row[], columns);
      return { ok: true as const, columns: names, sampleRows: rows.slice(0, 3), rowCount: rows.length, cost: Math.round(cost), triedWith };
    });
  } catch (e) {
    return { ok: false, errors: [friendly(e)] };
  }
}
