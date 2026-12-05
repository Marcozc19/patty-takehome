import { notFound, redirect } from "next/navigation";
import { client as sql } from "@/db";
import { getCtx } from "@/server/context";
import { getPeriod } from "@/server/period";
import { getBuilderApp, mintAppToken } from "@/server/data/apps";
import { ensureSession } from "@/server/apps/actions";
import { uiEvents } from "@/server/agent/session";
import { PROVIDERS, getConnection, managedAvailable } from "@/server/apps/connections";
import { inputDefaults } from "@/server/apps/inputs";
import { aiConfigured } from "@/server/ai/openai";
import { Builder } from "@/components/apps/builder";

export const dynamic = "force-dynamic";

export default async function BuildPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ start?: string }> }) {
  const { id } = await params;
  const { start } = await searchParams;
  const ctx = await getCtx();
  if (ctx.role !== "corporate") redirect(`/apps/${id}`);
  const app = await getBuilderApp(ctx, Number(id));
  if (!app) notFound();
  const session = await ensureSession(app.id);
  const [events, period] = await Promise.all([uiEvents(session.id), getPeriod()]);
  const previewVersionId = app.draftVersionId ?? app.publishedVersionId;
  const token = previewVersionId ? await mintAppToken(ctx, { id: app.id, version: { id: previewVersionId } }, { preview: true }) : null;
  const manifest = session.approvedManifest ?? session.manifest;
  const connections = await Promise.all(Object.entries(PROVIDERS).map(async ([pid, p]) => {
    const c = await getConnection(ctx.tenantId, pid);
    return { provider: pid, label: p.label, connected: Boolean(c), last4: (c?.secret_last4 as string) ?? null, managedAvailable: managedAvailable(pid) };
  }));
  const users = await sql`select id, name, title, role from users where tenant_id = ${ctx.tenantId} order by role desc, id`;
  const settingsRows = await sql`select location_id, values from app_settings where tenant_id = ${ctx.tenantId} and app_id = ${app.id}`;
  const settingsRow = settingsRows.find((r) => r.location_id === null);
  const settingsOverrides = Object.fromEntries(settingsRows.filter((r) => r.location_id !== null).map((r) => [String(r.location_id), r.values as Record<string, unknown>]));

  return (
    <Builder
      app={app}
      sessionState={session.state}
      events={events}
      autoStart={start === "1" && events.length === 0 && session.userRequest ? session.userRequest : null}
      preview={previewVersionId && token ? { versionId: previewVersionId, token } : null}
      manifest={manifest}
      inputDefaults={manifest ? inputDefaults(ctx, manifest, period.asOf) : {}}
      settingsValues={(settingsRow?.values as Record<string, unknown>) ?? {}}
      settingsOverrides={settingsOverrides}
      connections={connections}
      users={users.map((u) => ({ id: u.id as number, name: u.name as string, title: u.title as string, role: u.role as string }))}
      me={ctx.user.id}
      locations={ctx.locations}
      dataThrough={period.asOf}
      aiReady={aiConfigured()}
    />
  );
}
