import Link from "next/link";
import { CheckCircle2, CircleDashed, ShieldCheck } from "lucide-react";
import { getCtx } from "@/server/context";
import { connectionsOverview } from "@/server/apps/connections";
import { PageHeader, Section, Flag, EmptyState, th, td } from "@/components/platform";
import { ConnectCard } from "@/components/apps/connect-card";
import { DisconnectButton } from "@/components/apps/disconnect-button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { date, int } from "@/lib/format";

type Usage = { calls: number; errors: number; avgMs: number; lastUsed: Date } | null;
const when = (d: Date | string) => date(d, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Settings (corporate): the organization's connections and API keys, what uses them, and the call log. */
export default async function SettingsPage() {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") {
    return (
      <>
        <PageHeader title="Settings" scope={ctx.tenant.name} />
        <p className="text-sm text-ink-2">Settings are managed by your corporate team.</p>
      </>
    );
  }
  const { services, ai, recent } = await connectionsOverview(ctx);
  const yours = services.filter((s) => s.keyOwner === "client");
  const included = services.filter((s) => s.keyOwner === "platform");

  return (
    <>
      <PageHeader title="Settings" scope={`Connections and API keys for ${ctx.tenant.name}`} />

      <div className="flex flex-col gap-5">
        <Section title="Your connections" description="Services your organization connects with its own account. One key per service, shared by every app that is allowed to use it.">
          <div className="flex flex-col divide-y divide-rule-soft">
            {yours.map((s) => (
              <div key={s.id} className="grid gap-4 p-5 lg:grid-cols-[minmax(0,1fr)_300px]">
                <div className="flex min-w-0 flex-col gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[15px] font-semibold">{s.label}</h3>
                    {s.connected ? <Flag tone="pos">Connected</Flag> : <Flag tone="muted">Not connected</Flag>}
                    {s.connected && <Flag tone="muted">{s.mode === "byok" ? "Your key" : "Platform key"}</Flag>}
                  </div>
                  <p className="text-[13px] text-ink-2">{s.description}</p>
                  {s.connected && s.connectedBy && s.connectedAt && (
                    <p className="text-xs text-ink-3">
                      Connected by {s.connectedBy} on {date(s.connectedAt, { month: "short", day: "numeric", year: "numeric" })}.
                    </p>
                  )}
                  {/* Remount when the status changes so the card's own state follows the server. */}
                  <ConnectCard key={`${s.id}-${s.connected}-${s.last4}`} collapsed provider={s.id} label={s.label}
                    managedAvailable={s.managedAvailable} connected={s.connected} last4={s.last4} />
                  {s.connected && <div><DisconnectButton provider={s.id} label={s.label} publishedApps={s.apps.filter((a) => a.published).map((a) => a.name)} /></div>}
                </div>
                <div className="flex flex-col gap-4">
                  <UsageBlock usage={s.usage} />
                  <UsedBy apps={s.apps} />
                </div>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Included with the platform" description="Capabilities Patty provides and pays for. There is no key to add or manage.">
          <div className="flex flex-col divide-y divide-rule-soft">
            {included.map((s) => (
              <div key={s.id} className="grid gap-4 p-5 lg:grid-cols-[minmax(0,1fr)_300px]">
                <div className="flex min-w-0 flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-[15px] font-semibold">{s.label}</h3>
                    {s.connected ? <Flag tone="pos">On</Flag> : <Flag tone="warn">Not switched on</Flag>}
                  </div>
                  <p className="text-[13px] text-ink-2">{s.description}</p>
                </div>
                <div className="flex flex-col gap-4">
                  <UsageBlock usage={s.usage} />
                  <UsedBy apps={s.apps} />
                </div>
              </div>
            ))}
            <div className="grid gap-4 p-5 lg:grid-cols-[minmax(0,1fr)_300px]">
              <div className="flex min-w-0 flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-[15px] font-semibold">AI helper</h3>
                  <Flag tone="pos">On</Flag>
                </div>
                <p className="text-[13px] text-ink-2">Written summaries and comparisons inside apps. Each app&apos;s answer has a fixed layout set when it was built.</p>
              </div>
              <UsageBlock usage={ai} />
            </div>
          </div>
        </Section>

        <Section title="Recent calls" description="Every call an app makes to an outside service is recorded: who, which app, what, and how it went.">
          {recent.length === 0 ? <EmptyState>No calls yet.</EmptyState> : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className={th}>When</TableHead>
                  <TableHead className={th}>Service</TableHead>
                  <TableHead className={th}>App</TableHead>
                  <TableHead className={th}>Person</TableHead>
                  <TableHead className={th}>Request</TableHead>
                  <TableHead className={`${th} text-right`}>Result</TableHead>
                  <TableHead className={`${th} text-right`}>Time</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {recent.map((r, i) => (
                  <TableRow key={i}>
                    <TableCell className={`${td} whitespace-nowrap text-ink-2`}>{when(r.at)}</TableCell>
                    <TableCell className={td}>{r.service}</TableCell>
                    <TableCell className={td}>{r.app}</TableCell>
                    <TableCell className={td}>{r.user}</TableCell>
                    <TableCell className={`${td} max-w-[260px] truncate font-mono text-xs text-ink-2`}>{r.path}</TableCell>
                    <TableCell className={`${td} text-right`}>{r.status >= 200 && r.status < 400 ? <Flag tone="pos">OK</Flag> : <Flag tone="neg">{r.status ? `Error ${r.status}` : "Failed"}</Flag>}</TableCell>
                    <TableCell className={`${td} num text-right text-ink-2`}>{r.ms >= 1000 ? `${(r.ms / 1000).toFixed(1)} s` : `${r.ms} ms`}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Section>

        <p className="flex items-start gap-2 text-xs text-ink-3">
          <ShieldCheck size={14} className="mt-px shrink-0" />
          Keys are checked when saved, stored encrypted, and only used from our servers. Apps, the builder chat and your team never see them.
        </p>
      </div>
    </>
  );
}

function UsageBlock({ usage }: { usage: Usage }) {
  return (
    <div>
      <div className="text-xs font-medium text-ink-3">Last 30 days</div>
      {usage ? (
        <>
          <dl className="mt-1.5 grid grid-cols-3 gap-2">
            <Stat label="Calls" value={int(usage.calls)} />
            <Stat label="Errors" value={int(usage.errors)} bad={usage.errors > 0} />
            <Stat label="Avg time" value={usage.avgMs >= 1000 ? `${(usage.avgMs / 1000).toFixed(1)} s` : `${usage.avgMs} ms`} />
          </dl>
          <p className="mt-1.5 text-xs text-ink-3">Last used {when(usage.lastUsed)}</p>
        </>
      ) : <p className="mt-1.5 text-[13px] text-ink-3">Not used yet.</p>}
    </div>
  );
}

function Stat({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-ink-3">{label}</dt>
      <dd className={`num text-[15px] font-semibold ${bad ? "text-destructive" : ""}`}>{value}</dd>
    </div>
  );
}

function UsedBy({ apps }: { apps: { id: number; name: string; published: boolean }[] }) {
  return (
    <div>
      <div className="text-xs font-medium text-ink-3">Used by</div>
      {apps.length === 0 ? <p className="mt-1.5 text-[13px] text-ink-3">No apps yet.</p> : (
        <ul className="mt-1.5 flex flex-col gap-1">
          {apps.map((a) => (
            <li key={a.id} className="flex items-center gap-1.5 text-[13px]">
              {a.published ? <CheckCircle2 size={13} className="text-positive" /> : <CircleDashed size={13} className="text-ink-3" />}
              <Link href={a.published ? `/apps/${a.id}` : `/apps/${a.id}/build`} className="truncate hover:underline">{a.name}</Link>
              {!a.published && <span className="text-xs text-ink-3">draft</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
