import Link from "next/link";
import { LifeBuoy } from "lucide-react";
import { client as sql } from "@/db";
import { setEscalationStatus } from "@/server/agent/escalations";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const dynamic = "force-dynamic";

const TRIGGER: Record<string, string> = {
  missing_connection: "Needs a service we don't offer", missing_resource: "Needs data we don't expose",
  needs_write_access: "Needs to write core data or run server code", build_failures: "Builder couldn't get it working", repeated_error: "Same build error repeating",
  no_preview_progress: "No working preview", user_frustration: "Builder is frustrated", budget_exceeded: "Session budget used up",
  idle_after_error: "Builder left after an error", user_requested: "Builder asked for a person",
};
const SEVERITY: Record<string, string> = { high: "bg-[#fde8e6] text-destructive", medium: "bg-[#fdf0dc] text-warning", low: "bg-secondary text-ink-2" };
const STATUS: Record<string, string> = { open: "Open", in_progress: "In progress", resolved: "Resolved", wont_fix: "Won't fix" };

/**
 * Patty team inbox: every hand-off from the mini-app builder, across all customers. This is how the team finds out
 * that a builder asked for something too big, hit a missing connection or data source, or got stuck.
 * Internal page: it sits outside the customer platform, and in production it is behind staff sign-in.
 */
export default async function TeamInbox({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const { show } = await searchParams;
  const all = show === "all";
  const rows = await sql`
    select e.*, a.name as app_name,
      (select count(*)::int from agent_events ev where ev.session_id = e.session_id) as events
    from escalations e left join apps a on a.id = e.app_id
    where ${all ? sql`e.status not in ('draft', 'dismissed')` : sql`e.status in ('open', 'in_progress')`}
    order by case e.severity when 'high' then 0 when 'medium' then 1 else 2 end, e.created_at desc limit 100`;
  const asks = await sql`
    select trigger, count(*)::int as n from escalations where created_at > now() - interval '7 days' and status not in ('draft', 'dismissed') group by 1 order by 2 desc limit 5`;

  return (
    <main className="mx-auto max-w-[980px] px-5 py-8">
      <header className="flex flex-wrap items-end justify-between gap-4 pb-6">
        <div>
          <p className="flex items-center gap-2 text-xs font-medium text-ink-3"><LifeBuoy size={14} /> Patty team · internal</p>
          <h1 className="mt-1 text-[28px] leading-tight font-semibold tracking-[-0.02em]">Builder hand-offs</h1>
          <p className="mt-1 text-sm text-ink-2">Requests the app builder couldn&apos;t finish on its own, from every customer.</p>
        </div>
        <div className="flex items-center gap-3 text-[13px]">
          <Link href={all ? "/team" : "/team?show=all"} className="text-ink-2 underline-offset-2 hover:underline">{all ? "Show open only" : "Show resolved too"}</Link>
          <Link href="/dashboard" className="text-ink-2 underline-offset-2 hover:underline">Back to the platform</Link>
        </div>
      </header>

      {asks.length > 0 && (
        <p className="mb-5 text-[13px] text-ink-2">
          Last 7 days: {asks.map((a) => `${TRIGGER[a.trigger] ?? a.trigger} (${a.n})`).join(" · ")}
        </p>
      )}
      {rows.length === 0 && <Card className="p-6 text-sm text-ink-2 shadow-none">Nothing waiting. Hand-offs appear here the moment the builder escalates.</Card>}

      <div className="flex flex-col gap-4">
        {rows.map((e) => (
          <Card key={e.id} className="gap-0 p-5 shadow-none">
            <div className="flex flex-wrap items-center gap-2">
              <Badge className={`border-transparent font-medium ${SEVERITY[e.severity] ?? SEVERITY.low}`}>{e.severity}</Badge>
              <span className="text-[15px] font-semibold">{TRIGGER[e.trigger] ?? e.trigger}</span>
              <span className="ml-auto text-xs text-ink-3">{STATUS[e.status] ?? e.status} · {new Date(e.created_at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</span>
            </div>
            <p className="mt-1 text-[13px] text-ink-2">{e.tenant_name} · {e.user_email} ({e.user_role}){e.app_name ? ` · app “${e.app_name}”` : ""}</p>
            <dl className="mt-3 grid grid-cols-[110px_1fr] gap-x-3 gap-y-2 text-[13px]">
              <dt className="text-ink-3">They asked</dt><dd className="whitespace-pre-wrap">{e.user_request || "(no request text)"}</dd>
              <dt className="text-ink-3">What happened</dt><dd className="whitespace-pre-wrap">{e.problem_summary}</dd>
              {e.needed && <><dt className="text-ink-3">Would unblock</dt><dd>{Object.entries(e.needed as Record<string, unknown>).map(([k, v]) => `${k.replace(/_/g, " ")}: ${Array.isArray(v) ? v.join(", ") : String(v)}`).join("; ")}</dd></>}
              {e.last_error && <><dt className="text-ink-3">Last error</dt><dd><pre className="overflow-x-auto rounded bg-secondary p-2 text-xs whitespace-pre-wrap">{String(e.last_error).slice(0, 600)}</pre></dd></>}
              <dt className="text-ink-3">Session</dt><dd className="text-ink-2">#{e.session_id ?? "none"} · {e.events} logged events · {e.turns} agent turns · {Number(e.tokens_used).toLocaleString()} tokens{e.app_version_id ? ` · draft version ${e.app_version_id} saved` : ""}</dd>
              {e.resolution_note && <><dt className="text-ink-3">Note</dt><dd>{e.resolution_note}</dd></>}
            </dl>
            {(e.status === "open" || e.status === "in_progress") && (
              <form className="mt-4 flex flex-wrap items-center gap-2 border-t border-rule-soft pt-3">
                <Input name="note" placeholder="Note for the record (optional)" className="h-8 max-w-xs bg-background text-[13px]" />
                {e.status === "open" && <Button size="sm" variant="outline" formAction={setEscalationStatus.bind(null, e.id, "in_progress")}>I&apos;m on it</Button>}
                <Button size="sm" formAction={setEscalationStatus.bind(null, e.id, "resolved")}>Resolved</Button>
                <Button size="sm" variant="ghost" formAction={setEscalationStatus.bind(null, e.id, "wont_fix")}>Won&apos;t fix</Button>
              </form>
            )}
          </Card>
        ))}
      </div>
    </main>
  );
}
