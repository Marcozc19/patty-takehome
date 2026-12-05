import "server-only";
import { client as sql } from "@/db";
import type { Ctx } from "../context";
import { updateEvent } from "./session";

/**
 * Help tickets: a hand-off that the builder sees and agrees to before it reaches the Patty team.
 * The controller writes the `escalations` row as a draft (status 'draft') and shows it as a ticket card in the chat.
 * Nothing is sent until the builder presses Send: only then does the row become 'open' (the team inbox at /team)
 * and the webhook fire. "Not now" marks it 'dismissed'. The card's state lives in its agent_events payload.
 */
/**
 * Push the hand-off to wherever the team already looks (Slack / Teams incoming webhook), in addition to the inbox at /team.
 * Fire-and-forget: a failed alert never blocks the builder; the escalations row is the source of truth.
 */
export function notifyTeam(text: string) {
  const url = process.env.ESCALATION_WEBHOOK_URL;
  if (!url) return;
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: text.slice(0, 1500) }), signal: AbortSignal.timeout(5000) })
    .catch((e) => console.warn("[agent] escalation webhook failed", (e as Error).message));
}

/** The chat card (agent_events row) that shows this ticket. */
async function cardOf(sessionId: number | null, ticketId: number) {
  if (!sessionId) return null;
  const [e] = await sql`select id, payload from agent_events
    where session_id = ${sessionId} and type = 'escalation' and payload->>'id' = ${String(ticketId)} order by id desc limit 1`;
  return e ? { id: e.id as number, payload: e.payload as Record<string, unknown> } : null;
}

/**
 * The builder agreed: store what they want in their own words, put the ticket in the team inbox, and alert the team.
 * What's blocking it (problem_summary) stays as the agent wrote it: the builder isn't asked to diagnose the problem.
 */
export async function sendTicket(ctx: Ctx, appId: number, ticketId: number, wantsText: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const wants = wantsText.trim().slice(0, 4000);
  if (!wants) return { ok: false, error: "Say what you want so the team knows where to start." };
  const [row] = await sql`update escalations set status = 'open', user_request = ${wants}, created_at = now()
    where id = ${ticketId} and tenant_id = ${ctx.tenantId} and app_id = ${appId} and status = 'draft'
    returning session_id, severity, trigger, problem_summary`;
  if (!row) return { ok: false, error: "This ticket was already sent or closed." };
  const card = await cardOf(row.session_id, ticketId);
  if (card) await updateEvent(card.id, { ...card.payload, status: "sent", wants });
  notifyTeam(`[${row.severity}] ${ctx.tenant.name} (${ctx.user.email}) sent a help ticket from the app builder: ${row.trigger}. They want: ${wants.slice(0, 400)} Blocker: ${row.problem_summary}`);
  return { ok: true };
}

/** The builder chose not to send it. Nothing reaches the team. */
export async function dismissTicket(ctx: Ctx, appId: number, ticketId: number): Promise<{ ok: true } | { ok: false; error: string }> {
  const [row] = await sql`update escalations set status = 'dismissed'
    where id = ${ticketId} and tenant_id = ${ctx.tenantId} and app_id = ${appId} and status = 'draft' returning session_id`;
  if (!row) return { ok: false, error: "This ticket was already sent or closed." };
  const card = await cardOf(row.session_id, ticketId);
  if (card) await updateEvent(card.id, { ...card.payload, status: "dismissed" });
  return { ok: true };
}

/** A new ticket replaces any unsent one from the same session, so the chat never has two open ticket cards. */
export async function supersedeDrafts(sessionId: number) {
  const rows = await sql`update escalations set status = 'dismissed' where session_id = ${sessionId} and status = 'draft' returning id`;
  for (const r of rows) {
    const card = await cardOf(sessionId, r.id);
    if (card) await updateEvent(card.id, { ...card.payload, status: "dismissed" });
  }
}
