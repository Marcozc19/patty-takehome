"use server";

import { revalidatePath } from "next/cache";
import { client as sql } from "@/db";

/** Patty-team action on an escalation (the inbox at /team). Demo has no staff sign-in; production puts this behind it. */
export async function setEscalationStatus(id: number, status: string, formData: FormData) {
  if (!Number.isFinite(id) || !["open", "in_progress", "resolved", "wont_fix"].includes(status)) return;
  const note = String(formData.get("note") ?? "").trim().slice(0, 1000) || null;
  const done = status === "resolved" || status === "wont_fix";
  await sql`update escalations set status = ${status}, resolution_note = coalesce(${note}, resolution_note),
    resolved_at = ${done ? sql`now()` : sql`null`} where id = ${id}`;
  revalidatePath("/team");
}
