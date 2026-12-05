"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check, LifeBuoy } from "lucide-react";
import { sendTicketAction, dismissTicketAction } from "@/server/agent/escalations";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";

/**
 * Help ticket card. When the builder is stuck or frustrated, the agent fills in a ticket for the Patty team and shows
 * it here. The builder only confirms one thing, in their own words: what they want. What's blocking it is the agent's
 * note, shown read-only as "What's missing"; it goes to the team with the ticket (the builder isn't asked to diagnose
 * it). Nothing reaches the team before they press Send.
 */
export function TicketCard({ appId, ticket: t }: {
  appId: number;
  ticket: { id: number; status?: string; message?: string; wants?: string; blocker?: string; needed?: string; neededList?: string[] };
}) {
  // What the platform lacks, as the agent recorded it: one item per line when it came as a list.
  const missing = t.neededList?.length ? t.neededList : t.needed ? [t.needed] : [];
  const router = useRouter();
  // Cards saved before tickets needed consent have no status: those were sent straight to the team.
  const [status, setStatus] = useState(t.status ?? "sent");
  const [wants, setWants] = useState(t.wants ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [sending, setSending] = useState(false);
  const draft = status === "draft";

  const send = () => start(async () => {
    setError(null); setSending(true);
    const r = await sendTicketAction(appId, t.id, wants);
    if (!r.ok) { setError(r.error); setSending(false); return; }
    setStatus("sent");
    router.refresh();
  });
  const dismiss = () => start(async () => {
    setError(null);
    const r = await dismissTicketAction(appId, t.id);
    if (!r.ok) { setError(r.error); return; }
    setStatus("dismissed");
    router.refresh();
  });

  const title = draft ? "Get help from the Patty team" : status === "sent" ? "Sent to the Patty team" : "Help ticket not sent";
  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="flex items-center gap-2 border-b border-rule-soft px-4 py-2.5">
        <LifeBuoy size={15} className="text-brand" />
        <span className="text-[13px] font-medium">{title}</span>
        <span className="ml-auto text-xs text-ink-3">Ticket #{t.id}</span>
      </div>
      <div className="flex flex-col gap-3 px-4 py-3 text-[13px] [overflow-wrap:anywhere]">
        {t.message && draft && <p className="text-ink-2">{t.message} Check that this says what you want, add any detail, and send it when you&apos;re ready. Nothing is sent until you do.</p>}
        {status !== "dismissed" && (t.blocker || missing.length > 0) && (
          <div>
            <p className="mb-1 text-xs text-ink-3">What&apos;s missing</p>
            {t.blocker && <p>{t.blocker}</p>}
            {missing.length > 0 && <ul className="mt-1 list-disc space-y-0.5 pl-5 text-ink-2">{missing.map((m) => <li key={m}>{m}</li>)}</ul>}
          </div>
        )}
        {draft ? (
          <div>
            <Label htmlFor={`t-wants-${t.id}`} className="mb-1.5 text-xs text-ink-3">What you want</Label>
            <Textarea id={`t-wants-${t.id}`} rows={4} value={wants} onChange={(e) => setWants(e.target.value)}
              placeholder="Describe the app you're trying to get, in your own words" className="bg-background text-[13px]" />
          </div>
        ) : wants ? (
          <div>
            <p className="mb-1 text-xs text-ink-3">What you want</p>
            <p className="whitespace-pre-wrap">{wants}</p>
          </div>
        ) : null}
      </div>
      <div className="border-t border-rule-soft px-4 py-2.5">
        {draft && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" className="bg-brand text-white hover:bg-brand/90" disabled={pending || !wants.trim()} onClick={send}>{pending && sending ? "Sending…" : "Send to the Patty team"}</Button>
              <Button size="sm" variant="ghost" disabled={pending} onClick={dismiss}>Not now</Button>
            </div>
            <p className="mt-2 text-xs text-ink-3">The team also gets my notes on what&apos;s in the way, this conversation and your saved app draft, so you won&apos;t have to explain it again.</p>
            {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
          </>
        )}
        {status === "sent" && <p className="flex items-center gap-1.5 text-positive"><Check size={14} /> <span className="text-[13px]">The Patty team has your ticket and will follow up with you. Your draft is saved.</span></p>}
        {status === "dismissed" && <p className="text-[13px] text-ink-3">Nothing was sent. You can keep going here, or ask for a person any time.</p>}
      </div>
    </div>
  );
}
