"use server";

import { revalidatePath } from "next/cache";
import { client as sql } from "@/db";
import { getCtx } from "../context";
import { sendTicket, dismissTicket } from "./tickets";

/** Builder pressed "Send to the Patty team" on a ticket card: only now does the ticket reach the team. */
export async function sendTicketAction(appId: number, ticketId: number, wants: string) {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") return { ok: false as const, error: "Only corporate can do that." };
  const r = await sendTicket(ctx, appId, ticketId, String(wants ?? ""));
  if (r.ok) revalidatePath("/team");
  return r;
}

/** Builder pressed "Not now" on a ticket card. */
export async function dismissTicketAction(appId: number, ticketId: number) {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") return { ok: false as const, error: "Only corporate can do that." };
  return dismissTicket(ctx, appId, ticketId);
}

/** Patty-team action on an escalation (the inbox at /team). Demo has no staff sign-in; production puts this behind it. */
export async function setEscalationStatus(id: number, status: string, formData: FormData) {
  if (!Number.isFinite(id) || !["open", "in_progress", "resolved", "wont_fix"].includes(status)) return;
  const note = String(formData.get("note") ?? "").trim().slice(0, 1000) || null;
  const done = status === "resolved" || status === "wont_fix";
  await sql`update escalations set status = ${status}, resolution_note = coalesce(${note}, resolution_note),
    resolved_at = ${done ? sql`now()` : sql`null`} where id = ${id}`;
  revalidatePath("/team");
}
