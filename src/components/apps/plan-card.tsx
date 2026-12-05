"use client";

import { Fragment, useState } from "react";
import { ClipboardList, Check, ChevronRight } from "lucide-react";
import type { Manifest } from "@/server/apps/manifest";
import { RESOURCE_LABEL, PROVIDER_LABEL, opensDirect } from "@/server/apps/manifest";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

const TYPE_LABEL = { report: "Report", calculator: "Calculator", tracker: "Tracker", explorer: "Explorer" } as const;
const INPUT_KIND: Record<string, string> = {
  text: "text", textarea: "text", number: "number", boolean: "yes/no", select: "choice", month: "month", date: "date", location: "location",
};

const humanize = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase();

/** Who can change saved records, in plain words (the gateway enforces exactly this). */
function describeAccess(a: Manifest["collections"][number]["access"] | undefined): string {
  if (!a) return "everyone who can see it can add and edit"; // plans saved before write rules existed
  const one = (label: string, r: { insert: boolean; update: string; remove: string }) => {
    const can = [r.insert ? "add" : "", r.update === "all" ? "edit any" : r.update === "own" ? "edit their own" : "", r.remove === "all" ? "delete any" : r.remove === "own" ? "delete their own" : ""].filter(Boolean);
    return `${label} ${can.length ? can.join(", ") : "read only"}`;
  };
  const parts = [one("corporate:", a.corporate), one("GMs:", a.gm)];
  if (a.agm) parts.push(one("assistant GMs:", a.agm));
  if (a.kitchen_manager) parts.push(one("kitchen managers:", a.kitchen_manager));
  const who: Record<string, string> = { corporate: "corporate", gm: "GMs", agm: "assistant GMs", kitchen_manager: "kitchen managers" };
  const locked = Object.entries(a.restrictedFields).map(([f, r]) => `only ${r.roles.map((x) => who[x] ?? x).join(" and ")} can set the ${humanize(f)}`);
  return [...parts, ...locked].join("; ");
}

/** The plan card: the manifest in plain language. Same source as the About card users see. */
export function PlanCard({ manifest: m, status, revision, reply, busy, onApprove, onRevise }: {
  manifest: Manifest; status: string; revision?: boolean; reply?: string | null; busy?: boolean;
  onApprove?: () => void; onRevise?: (text: string) => void;
}) {
  const [changing, setChanging] = useState(false);
  const [text, setText] = useState("");
  const pending = status === "pending";
  // What the builder signs off on, in their terms: what it is, what people put in, what they get, and who sees what.
  const rows: [string, React.ReactNode][] = [
    ["What it does", m.summary],
    ["You choose", m.inputs.length ? (
      <>
        <ul className="space-y-0.5">{m.inputs.map((i) => <li key={i.key}>{i.label} <span className="text-ink-3">({INPUT_KIND[i.type]}{i.required ? "" : ", optional"}{i.type === "location" && i.allowCustomCoordinates ? ", corporate can also enter another address" : ""})</span></li>)}</ul>
        <p className="mt-1 text-ink-3">{opensDirect(m) ? "Opens straight to results for the person's own restaurant and the current period; these show as filters." : "Asked before the app opens, already filled in with sensible defaults."}</p>
      </>
    ) : "Nothing. It opens straight to results."],
    ["You get", <ul key="get" className="list-disc space-y-0.5 pl-4">{m.about.youGet.map((x) => <li key={x}>{x}</li>)}</ul>],
    ["Corporate", m.roles.corporate],
    ["GMs", m.roles.gm],
    ...(m.roles.agm ? [["Assistant GMs", m.roles.agm] as [string, React.ReactNode]] : []),
    ...(m.roles.kitchen_manager ? [["Kitchen managers", m.roles.kitchen_manager] as [string, React.ReactNode]] : []),
  ];
  // The technical side of the same plan (what the gateway enforces). Folded away: most builders never need it.
  const details: [string, React.ReactNode][] = [
    ["Reads", ["Locations", ...m.data.map((d) => RESOURCE_LABEL[d])].join(", ")],
    ...((m.queries ?? []).length ? [["Custom lookups", (
      <ul key="q" className="space-y-0.5">{m.queries.map((q) => <li key={q.name}>{q.description}</li>)}</ul>
    )] as [string, React.ReactNode]] : []),
    ["Saves", m.collections.length ? (
      <ul className="space-y-0.5">{m.collections.map((c) => <li key={c.name}>{c.description || c.name} <span className="text-ink-3">({describeAccess(c.access)})</span></li>)}</ul>
    ) : "Nothing"],
    ["Outside services", [...m.connections.map((c) => PROVIDER_LABEL[c]), ...(m.ai ? ["AI text (for summaries and comparisons)"] : [])].join(", ") || "None"],
    ...((m.aiOutputs ?? []).length ? [["AI answers", (
      <ul key="ai" className="space-y-0.5">{m.aiOutputs.map((o) => <li key={o.name}>{o.description} <span className="text-ink-3">(always the same sections: {Object.keys((o.schema as { properties?: object }).properties ?? {}).map(humanize).join(", ")})</span></li>)}</ul>
    )] as [string, React.ReactNode]] : []),
    ["Rules you set", m.settings.length ? m.settings.map((s) => s.label).join(", ") : "None"],
  ];
  return (
    <div className="rounded-lg border border-border bg-card">
      <div className="flex items-center gap-2 border-b border-rule-soft px-4 py-2.5">
        <ClipboardList size={15} className="text-brand" />
        <span className="text-[13px] font-medium">{revision ? "Updated plan" : "Plan"}: {m.name}</span>
        <span className="ml-auto text-xs text-ink-3">{TYPE_LABEL[m.type]}</span>
      </div>
      <dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-2 px-4 py-3 text-[13px] [overflow-wrap:anywhere]">
        {rows.map(([k, v]) => (<Fragment key={k}><dt className="text-ink-3">{k}</dt><dd>{v}</dd></Fragment>))}
      </dl>
      <details className="group border-t border-rule-soft px-4 py-2.5 text-[13px]">
        <summary className="flex cursor-pointer list-none items-center gap-1 text-xs text-ink-3 hover:text-ink-2 [&::-webkit-details-marker]:hidden">
          <ChevronRight size={13} className="transition-transform group-open:rotate-90" /> Data and permissions
        </summary>
        <dl className="mt-2 grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-2 [overflow-wrap:anywhere]">
          {details.map(([k, v]) => (<Fragment key={k}><dt className="text-ink-3">{k}</dt><dd>{v}</dd></Fragment>))}
        </dl>
      </details>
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
