import "server-only";
import { client as sql } from "@/db";

/** JSON param (the drizzle client passes json values through unserialized, so stringify + cast). */
const j = (v: unknown) => sql`${JSON.stringify(v ?? null)}::jsonb`;
import type { Manifest } from "../apps/manifest";
import type { ResponseInputItem } from "openai/resources/responses/responses";

export type Pending = {
  previousResponseId?: string;
  /** A blocking tool call (plan approval, question) waiting on the builder. */
  waiting?: { callId: string; name: string; args: Record<string, unknown> };
  /** Results already computed for the other tool calls of the same model turn. */
  results?: { call_id: string; output: string }[];
  frustration?: number;
  autoFixes?: number;
  nudged?: boolean;
  /** Tool outputs that must go first in the next model call (closing an abandoned card, or a paused turn). */
  closing?: ResponseInputItem[];
  pendingInput?: ResponseInputItem[];
  /** Model turns in a row that were stopped for running too long. */
  turnTimeouts?: number;
};

export type Session = {
  id: number; tenantId: number; appId: number; userId: number; state: string; userRequest: string;
  files: Record<string, string>; manifest: Manifest | null; approvedManifest: Manifest | null; pending: Pending;
  turns: number; tokens: number; buildFailStreak: number; lastErrorSig: string | null; turnsSincePreview: number;
  dirty: boolean;
};

/** UI-visible event types (rendered in the builder chat). Everything else is internal log. */
export const UI_EVENTS = ["user_message", "assistant_text", "step", "plan", "ask", "connect", "preview", "escalation", "intake", "error", "notice"] as const;

function shape(r: Record<string, unknown>): Session {
  return {
    id: r.id as number, tenantId: r.tenant_id as number, appId: r.app_id as number, userId: r.user_id as number,
    state: r.state as string, userRequest: r.user_request as string,
    files: (r.files as Record<string, string>) ?? {}, manifest: (r.manifest as Manifest) ?? null,
    approvedManifest: (r.approved_manifest as Manifest) ?? null, pending: (r.pending as Pending) ?? {},
    turns: r.turns as number, tokens: r.tokens as number, buildFailStreak: r.build_fail_streak as number,
    lastErrorSig: (r.last_error_sig as string) ?? null, turnsSincePreview: r.turns_since_preview as number, dirty: false,
  };
}

export async function latestSession(tenantId: number, appId: number): Promise<Session | null> {
  const [r] = await sql`select * from build_sessions where tenant_id = ${tenantId} and app_id = ${appId} order by id desc limit 1`;
  return r ? shape(r) : null;
}

export async function createSession(tenantId: number, appId: number, userId: number, seed?: { files: Record<string, string>; manifest: unknown }) {
  const [r] = await sql`insert into build_sessions (tenant_id, app_id, user_id, state, files, manifest, approved_manifest)
    values (${tenantId}, ${appId}, ${userId}, ${seed ? "preview" : "intake"}, ${j(seed?.files ?? {})},
            ${seed ? j(seed.manifest as never) : null}, ${seed ? j(seed.manifest as never) : null}) returning *`;
  return shape(r);
}

export async function saveSession(s: Session) {
  await sql`update build_sessions set state = ${s.state}, user_request = ${s.userRequest}, files = ${j(s.files)},
    manifest = ${s.manifest ? j(s.manifest as never) : null}, approved_manifest = ${s.approvedManifest ? j(s.approvedManifest as never) : null},
    pending = ${j(s.pending as never)}, turns = ${s.turns}, tokens = ${s.tokens}, build_fail_streak = ${s.buildFailStreak},
    last_error_sig = ${s.lastErrorSig}, turns_since_preview = ${s.turnsSincePreview}, updated_at = now()
    where id = ${s.id}`;
}

/**
 * Run lock in the database (server instances don't share memory). The lock expires by itself, so a function that
 * is killed mid-run can't leave the session stuck: the next request takes over once the old one can no longer be alive.
 */
export async function acquireLock(sessionId: number, ms: number): Promise<boolean> {
  const rows = await sql`update build_sessions set locked_until = now() + ${ms} * interval '1 millisecond'
    where id = ${sessionId} and (locked_until is null or locked_until < now()) returning id`;
  return rows.length > 0;
}
export async function releaseLock(sessionId: number) {
  await sql`update build_sessions set locked_until = null where id = ${sessionId}`;
}

export async function logEvent(sessionId: number, type: string, payload: unknown) {
  const [r] = await sql`insert into agent_events (session_id, seq, type, payload)
    values (${sessionId}, coalesce((select max(seq) from agent_events where session_id = ${sessionId}), 0) + 1, ${type}, ${j(payload as never)})
    returning id, seq`;
  return r as { id: number; seq: number };
}

export async function updateEvent(id: number, payload: unknown) {
  await sql`update agent_events set payload = ${j(payload as never)} where id = ${id}`;
}

export type UiEvent = { id: number; seq: number; type: string; payload: Record<string, unknown>; createdAt: string };
export async function uiEvents(sessionId: number): Promise<UiEvent[]> {
  const rows = await sql`select id, seq, type, payload, created_at from agent_events
    where session_id = ${sessionId} and type in ${sql([...UI_EVENTS])} order by seq`;
  return rows.map((r) => ({ id: r.id, seq: r.seq, type: r.type, payload: r.payload, createdAt: new Date(r.created_at).toISOString() }));
}

export async function recentEvents(sessionId: number, n = 40) {
  const rows = await sql`select type, payload from agent_events where session_id = ${sessionId} order by seq desc limit ${n}`;
  return rows.reverse().map((r) => ({ type: r.type as string, payload: r.payload }));
}
