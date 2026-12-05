import "server-only";
import { createHash } from "node:crypto";
import { client as sql } from "@/db";
import type { Ctx } from "../context";
import type { AppToken } from "./token";

/**
 * Run history (`app_runs`): one row each time an app is opened, kept per organization and app.
 *  - recordRun: called when the sandboxed document is served, i.e. when a run really starts, with the inputs it runs on.
 *  - noteCall:  called by the gateway after every SDK call, so the run shows how much it did and whether anything failed.
 * History is a record, not a gate: if writing it fails, the app still opens and the call still returns.
 */
const hash = (rawToken: string) => createHash("sha256").update(rawToken).digest("hex");

export async function recordRun(token: AppToken, rawToken: string, run: { locationId: number | null; inputs: Record<string, unknown> }) {
  try {
    await sql`insert into app_runs (tenant_id, app_id, version_id, user_id, actor_id, location_id, preview, inputs, token_hash)
      values (${token.tenantId}, ${token.appId}, ${token.versionId}, ${token.sub}, ${token.actor}, ${run.locationId}, ${token.preview},
              ${JSON.stringify(run.inputs ?? {})}::jsonb, ${hash(rawToken)})`;
  } catch (e) {
    console.warn("[runs] could not record run", (e as Error).message);
  }
}

/** Count a gateway call on the latest run opened with this token (changing inputs reloads the app as a new run). */
export async function noteCall(rawToken: string | null, error: string | null) {
  if (!rawToken) return;
  try {
    await sql`update app_runs set calls = calls + 1, errors = errors + ${error ? 1 : 0},
        last_error = coalesce(${error ? error.slice(0, 300) : null}, last_error), last_call_at = now()
      where id = (select id from app_runs where token_hash = ${hash(rawToken)} order by id desc limit 1)`;
  } catch (e) {
    console.warn("[runs] could not count call", (e as Error).message);
  }
}

export type AppRun = {
  id: number; startedAt: Date; lastCallAt: Date | null; calls: number; errors: number; lastError: string | null;
  preview: boolean; inputs: Record<string, unknown>; version: number; userName: string; userRole: string;
  /** Set when corporate looked at the app as this user ("View as"). */
  viewedBy: string | null; location: string | null;
};

/** An app's recent runs. Corporate sees every run in the organization; location staff see their own. */
export async function listAppRuns(ctx: Ctx, appId: number, limit = 20): Promise<{ runs: AppRun[]; total: number }> {
  try {
    const mine = ctx.role === "corporate" ? sql`` : sql`and r.user_id = ${ctx.user.id}`;
    const rows = await sql`
      select r.id, r.started_at, r.last_call_at, r.calls, r.errors, r.last_error, r.preview, r.inputs,
        v.number as version, u.name as user_name, u.role::text as user_role, l.name as location,
        case when r.actor_id <> r.user_id then a.name end as viewed_by
      from app_runs r
      join app_versions v on v.id = r.version_id
      join users u on u.id = r.user_id
      join users a on a.id = r.actor_id
      left join locations l on l.id = r.location_id
      where r.tenant_id = ${ctx.tenantId} and r.app_id = ${appId} ${mine}
      order by r.started_at desc limit ${limit}`;
    const [{ n }] = await sql`select count(*)::int as n from app_runs r where r.tenant_id = ${ctx.tenantId} and r.app_id = ${appId} ${mine}`;
    return {
      total: n,
      runs: rows.map((r) => ({
        id: r.id, startedAt: r.started_at, lastCallAt: r.last_call_at, calls: r.calls, errors: r.errors, lastError: r.last_error,
        preview: r.preview, inputs: (typeof r.inputs === "string" ? JSON.parse(r.inputs) : r.inputs) ?? {}, version: r.version,
        userName: r.user_name, userRole: r.user_role, viewedBy: r.viewed_by, location: r.location,
      })),
    };
  } catch (e) {
    console.warn("[runs] could not read run history", (e as Error).message);
    return { runs: [], total: 0 };
  }
}
