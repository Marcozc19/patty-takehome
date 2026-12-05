import Link from "next/link";
import { LinkSpinner } from "@/components/pending";
import { Plus, Pencil, Inbox } from "lucide-react";
import { client as sql } from "@/db";
import { getCtx } from "@/server/context";
import { listAppsForUser } from "@/server/data/apps";
import { PROVIDERS, getConnection, managedAvailable } from "@/server/apps/connections";
import { PageHeader, Section } from "@/components/platform";
import { AppIcon } from "@/components/app-icon";
import { ConnectCard } from "@/components/apps/connect-card";
import { DeleteAppButton } from "@/components/apps/delete-app-button";
import { DeleteUnbuiltDraftsButton } from "@/components/apps/delete-unbuilt-drafts-button";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { date } from "@/lib/format";

/** Apps library: every tool available to you, each with "Use". Corporate also manages drafts, connections and requests. */
export default async function AppsPage() {
  const ctx = await getCtx();
  const apps = await listAppsForUser(ctx);
  const isCorp = ctx.role === "corporate";
  const published = apps.filter((a) => a.status === "published");
  const drafts = apps.filter((a) => a.status !== "published");
  const connections = isCorp ? await Promise.all(Object.entries(PROVIDERS).filter(([, p]) => p.keyOwner === "client").map(async ([id, p]) => ({ id, label: p.label, conn: await getConnection(ctx.tenantId, id), managed: managedAvailable(id) }))) : [];
  const requests = isCorp ? await sql`select r.id, r.title, r.body, r.created_at, u.name, l.name as location from app_requests r join users u on u.id = r.user_id left join locations l on l.id = r.location_id where r.tenant_id = ${ctx.tenantId} and r.status = 'open' order by r.created_at desc limit 10` : [];

  return (
    <>
      <PageHeader title="Apps" scope={isCorp ? `Tools for ${ctx.tenant.name}` : "Tools your team set up for you"}
        actions={isCorp
          ? <Button asChild className="bg-brand text-white hover:bg-brand/90"><Link href="/apps/new"><Plus size={16} /> Build an app<LinkSpinner /></Link></Button>
          : <Button asChild variant="outline"><Link href="/apps/request">Request a tool<LinkSpinner /></Link></Button>} />

      {published.length === 0 && <p className="text-sm text-ink-2">No apps yet.</p>}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {published.map((a) => <AppCard key={a.id} app={a} isCorp={isCorp} />)}
      </div>

      {isCorp && drafts.length > 0 && (
        <>
          <div className="mt-9 mb-3 flex items-center gap-3">
            <h2 className="text-[15px] font-semibold">Drafts</h2>
            <DeleteUnbuiltDraftsButton />
          </div>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{drafts.map((a) => <AppCard key={a.id} app={a} isCorp />)}</div>
        </>
      )}

      {isCorp && (
        <div className="mt-9 grid gap-5 lg:grid-cols-2">
          <Section title="Connected services" description="Keys are added from the builder when an app needs one. Shared by all apps."
            aside={<Link href="/settings" className="text-[13px] text-brand hover:underline">Manage in Settings</Link>}>
            <div className="flex flex-col gap-3 p-4">
              {connections.map((c) => (
                <ConnectCard key={c.id} collapsed provider={c.id} label={c.label} managedAvailable={c.managed} connected={Boolean(c.conn)} last4={c.conn?.secret_last4 ?? null} />
              ))}
            </div>
          </Section>
          <Section title="Requests from your team" description="Tools GMs asked for. Open one in the builder to start.">
            {requests.length === 0 ? <p className="flex items-center gap-2 px-5 py-4 text-sm text-ink-3"><Inbox size={15} /> No open requests.</p> : (
              <ul className="divide-y divide-rule-soft">
                {requests.map((r) => (
                  <li key={r.id} className="px-5 py-3">
                    <div className="text-[14px] font-medium">{r.title}</div>
                    {r.body && <p className="mt-0.5 line-clamp-2 text-[13px] text-ink-2">{r.body}</p>}
                    <p className="mt-1 text-xs text-ink-3">{r.name}{r.location ? `, ${r.location}` : ""} · {date(r.created_at)}</p>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      )}
    </>
  );
}

function AppCard({ app: a, isCorp }: { app: Awaited<ReturnType<typeof listAppsForUser>>[number]; isCorp: boolean }) {
  const live = a.status === "published";
  return (
    <Card className="flex flex-col gap-0 p-5 shadow-none">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-brand/12 text-brand"><AppIcon name={a.icon} size={20} /></span>
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-semibold">{a.name}</h3>
          <p className="mt-0.5 line-clamp-2 text-[13px] text-ink-2">{a.summary}</p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5 text-xs text-ink-3">
        {isCorp && <Badge variant="secondary" className="font-normal">{live ? a.audience : "Draft"}</Badge>}
        {isCorp && a.hasDraft && live && <Badge variant="secondary" className="font-normal text-warning">Unpublished changes</Badge>}
        <span className="self-center">By {a.builderName}{a.publishedAt ? `, ${date(a.publishedAt)}` : ""}</span>
      </div>
      <div className="mt-4 flex gap-2 pt-1">
        {live && <Button asChild size="sm" className="bg-brand text-white hover:bg-brand/90"><Link href={`/apps/${a.id}`}>Use<LinkSpinner /></Link></Button>}
        {isCorp && <Button asChild size="sm" variant="outline"><Link href={`/apps/${a.id}/build`}><Pencil size={14} /> {live ? "Edit" : "Open builder"}<LinkSpinner /></Link></Button>}
        {isCorp && <DeleteAppButton appId={a.id} name={a.name} published={live} />}
      </div>
    </Card>
  );
}
