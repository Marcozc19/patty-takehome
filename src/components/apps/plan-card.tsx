"use client";

import { Fragment, useState } from "react";
import { ClipboardList, Check } from "lucide-react";
import type { Manifest } from "@/server/apps/manifest";
import { RESOURCE_LABEL, PROVIDER_LABEL } from "@/server/apps/manifest";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

const TYPE_LABEL = { report: "Report", calculator: "Calculator", tracker: "Tracker", explorer: "Explorer" } as const;
const INPUT_KIND: Record<string, string> = {
  text: "text", textarea: "text", number: "number", boolean: "yes/no", select: "choice", month: "month", date: "date", location: "location",
};

/** The plan card: the manifest in plain language. Same source as the About card users see. */
export function PlanCard({ manifest: m, status, revision, reply, busy, onApprove, onRevise }: {
  manifest: Manifest; status: string; revision?: boolean; reply?: string | null; busy?: boolean;
  onApprove?: () => void; onRevise?: (text: string) => void;
}) {
  const [changing, setChanging] = useState(false);
  const [text, setText] = useState("");
  const pending = status === "pending";
  const rows: [string, React.ReactNode][] = [
    ["What it does", <>{m.summary}<ul className="mt-1 list-disc pl-4 text-ink-2">{m.about.youGet.map((x) => <li key={x}>{x}</li>)}</ul></>],
    ["People fill in", m.inputs.length ? (
      <ul className="space-y-0.5">{m.inputs.map((i) => <li key={i.key}>{i.label} <span className="text-ink-3">({INPUT_KIND[i.type]}{i.required ? "" : ", optional"}{i.type === "location" && i.allowCustomCoordinates ? ", or latitude/longitude" : ""})</span></li>)}</ul>
    ) : "Nothing. It opens straight to results."],
    ["Reads", ["Locations", ...m.data.map((d) => RESOURCE_LABEL[d])].join(", ")],
    ["Saves", m.collections.length ? m.collections.map((c) => c.description || c.name).join("; ") : "Nothing"],
    ["Outside services", [...m.connections.map((c) => PROVIDER_LABEL[c]), ...(m.ai ? ["AI text (for summaries and comparisons)"] : [])].join(", ") || "None"],
    ["Rules you set", m.settings.length ? m.settings.map((s) => s.label).join(", ") : "None"],
    ["Corporate", m.roles.corporate],
    ["GMs", m.roles.gm],
  ];
  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="flex items-center gap-2 border-b border-rule-soft px-4 py-2.5">
        <ClipboardList size={15} className="text-brand" />
        <span className="text-[13px] font-medium">{revision ? "Updated plan" : "Plan"}: {m.name}</span>
        <span className="ml-auto text-xs text-ink-3">{TYPE_LABEL[m.type]}</span>
      </div>
      <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 px-4 py-3 text-[13px]">
        {rows.map(([k, v]) => (<Fragment key={k}><dt className="text-ink-3">{k}</dt><dd>{v}</dd></Fragment>))}
      </dl>
      <div className="border-t border-rule-soft px-4 py-2.5">
        {status === "approved" && <p className="flex items-center gap-1.5 text-[13px] text-positive"><Check size={14} /> Approved</p>}
        {status === "changes_requested" && <p className="text-[13px] text-ink-2">You asked for changes{reply ? `: “${reply}”` : ""}</p>}
        {status === "cancelled" && <p className="text-[13px] text-ink-3">Closed</p>}
        {pending && !changing && (
          <div className="flex gap-2">
            <Button size="sm" className="bg-brand text-white hover:bg-brand/90" disabled={busy} onClick={onApprove}>Looks good, build it</Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setChanging(true)}>Change something</Button>
          </div>
        )}
        {pending && changing && (
          <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (text.trim()) onRevise?.(text); }}>
            <Textarea autoFocus rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="What should be different?" className="bg-background" />
            <div className="flex gap-2"><Button size="sm" type="submit" disabled={busy || !text.trim()}>Send</Button><Button size="sm" type="button" variant="ghost" onClick={() => setChanging(false)}>Cancel</Button></div>
          </form>
        )}
      </div>
    </div>
  );
}
