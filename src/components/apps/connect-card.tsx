"use client";

import { useState, useTransition } from "react";
import { KeyRound, CheckCircle2 } from "lucide-react";
import { connectAction } from "@/server/apps/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * "Connect Google Places" card. The key goes straight to a server action (encrypted at rest, checked on save);
 * it never enters the chat, the agent's context, or the app.
 */
export function ConnectCard({ provider, label, reason, managedAvailable, connected: initiallyConnected, last4, onConnected, compact, collapsed }: {
  provider: string; label: string; reason?: string; managedAvailable: boolean; connected?: boolean; last4?: string | null;
  onConnected?: () => void; compact?: boolean; /** start closed (Apps page): only ask for a key when someone chooses to */ collapsed?: boolean;
}) {
  const [connected, setConnected] = useState(Boolean(initiallyConnected));
  const [editing, setEditing] = useState(!initiallyConnected && !collapsed);
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const save = (mode: "managed" | "byok") => start(async () => {
    setError(null);
    const r = await connectAction(provider, mode, mode === "byok" ? key : undefined);
    if (!r.ok) { setError(r.error); return; }
    setConnected(true); setEditing(false); setKey("");
    onConnected?.();
  });

  return (
    <div className="rounded-lg border border-border bg-card p-4">
      <div className="flex items-start gap-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-md bg-brand/12 text-brand">
          {connected ? <CheckCircle2 size={16} /> : <KeyRound size={16} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-medium">{connected ? `${label} is connected` : collapsed && !editing ? label : `Connect ${label}`}</div>
          {reason && !connected && <p className="mt-0.5 text-[13px] text-ink-2">{reason}</p>}
          {connected && !editing && (
            <p className="mt-0.5 text-[13px] text-ink-2">
              {last4 ? `Using your key ending in ${last4}.` : "Ready for every app that needs it."}{" "}
              {!compact && <button className="cursor-pointer text-brand hover:underline active:opacity-60" onClick={() => setEditing(true)}>Replace key</button>}
            </p>
          )}
          {!connected && !editing && (
            <p className="mt-0.5 text-[13px] text-ink-2">Not connected. The builder asks for it when an app needs it.{" "}
              <button className="cursor-pointer text-brand hover:underline active:opacity-60" onClick={() => setEditing(true)}>Add a key now</button></p>
          )}
          {!connected && editing && <p className="mt-0.5 text-xs text-ink-3">Until it&apos;s connected, the preview uses sample data.</p>}
          {editing && (
            <div className="mt-3 flex flex-col gap-2">
              <div className="flex gap-2">
                <Input type="password" autoComplete="off" placeholder="Paste your API key" value={key} onChange={(e) => setKey(e.target.value)} className="bg-background" aria-label={`${label} API key`} />
                <Button onClick={() => save("byok")} disabled={pending || key.trim().length < 8}>{pending ? "Checking…" : "Save key"}</Button>
              </div>
              {managedAvailable && (
                <button className="cursor-pointer self-start text-[13px] text-brand hover:underline active:opacity-60 disabled:cursor-default disabled:opacity-50" disabled={pending} onClick={() => save("managed")}>
                  Or use the platform&apos;s key (billed to your plan)
                </button>
              )}
              <p className="text-xs text-ink-3">We check the key, store it encrypted, and only use it from our servers. Apps never see it.</p>
              {error && <p className="text-xs text-destructive">{error}</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
