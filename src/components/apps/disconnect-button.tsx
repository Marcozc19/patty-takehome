"use client";

import { useState, useTransition } from "react";
import { disconnectAction } from "@/server/apps/actions";
import { Button } from "@/components/ui/button";

/** Two-step "Disconnect" for Settings → Connections. Says which published apps lose live data before it removes the key. */
export function DisconnectButton({ provider, label, publishedApps }: { provider: string; label: string; publishedApps: string[] }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (!confirming) return <Button size="sm" variant="outline" onClick={() => setConfirming(true)}>Disconnect</Button>;
  return (
    <div className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3">
      <p className="text-[13px] text-ink-2">
        Remove the {label} key? We delete our stored copy.{" "}
        {publishedApps.length > 0
          ? `${publishedApps.join(", ")} will stop working for your team until a key is connected again.`
          : "No published app uses it right now."}
      </p>
      <div className="flex gap-2">
        <Button size="sm" variant="destructive" disabled={pending}
          onClick={() => start(async () => { setError(null); const r = await disconnectAction(provider); if (!r.ok) setError(r.error); else setConfirming(false); })}>
          {pending ? "Removing…" : "Remove key"}
        </Button>
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(false)}>Cancel</Button>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
