import { notFound } from "next/navigation";
import { client as sql } from "@/db";
import { getCtx } from "@/server/context";
import { getPeriod } from "@/server/period";
import { getRunnableApp, mintAppToken, getSettingsForDisplay } from "@/server/data/apps";
import { AppFrame } from "@/components/app-frame";
import { AppIcon } from "@/components/app-icon";
import { AppAbout } from "@/components/app-about";
import { date } from "@/lib/format";

export default async function AppRunPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getCtx();
  const app = await getRunnableApp(ctx, Number(id));
  if (!app) notFound();
  const [period, settings, token] = await Promise.all([
    getPeriod(), getSettingsForDisplay(ctx, app.id, app.manifest), mintAppToken(ctx, app),
  ]);
  await sql`update app_notifications set seen_at = now() where user_id = ${ctx.user.id} and app_id = ${app.id} and kind = 'app_published' and seen_at is null`;

  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-4 pb-5">
        <div className="flex items-start gap-3.5">
          <span className="mt-1 grid size-10 place-items-center rounded-lg bg-brand/12 text-brand"><AppIcon name={app.icon} size={20} /></span>
          <div>
            <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.02em]">{app.name}</h1>
            <p className="mt-1 text-sm text-ink-2">{app.summary}</p>
            <p className="mt-0.5 text-xs text-ink-3">
              Built by {app.builder.name}, version {app.version.number}, updated {date(app.version.createdAt)}
            </p>
          </div>
        </div>
        <div id="app-actions" className="flex items-center gap-2" />
      </header>

      <AppAbout manifest={app.manifest} settings={settings} role={ctx.role} dataThrough={period.asOf} />

      <div className="mt-5">
        <AppFrame versionId={app.version.id} token={token} />
      </div>
    </>
  );
}
