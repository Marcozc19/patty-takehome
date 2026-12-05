import Link from "next/link";
import { LinkSpinner } from "@/components/pending";
import { notFound } from "next/navigation";
import { Pencil, SlidersHorizontal } from "lucide-react";
import { client as sql } from "@/db";
import { getCtx } from "@/server/context";
import { getPeriod } from "@/server/period";
import { opensDirect } from "@/server/apps/manifest";
import { getRunnableApp, mintAppToken, getSettingsForDisplay } from "@/server/data/apps";
import { resolveInputs, inputDefaults, describeInput } from "@/server/apps/inputs";
import { decodeInputs, encodeInputs } from "@/lib/inputs-codec";
import { AppFrame } from "@/components/app-frame";
import { AppIcon } from "@/components/app-icon";
import { AppAbout } from "@/components/app-about";
import { AppRuns } from "@/components/app-runs";
import { listAppRuns } from "@/server/apps/runs";
import { RunForm } from "@/components/apps/run-form";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { date } from "@/lib/format";

/**
 * Run page. Apps with inputs open on the "Use" form (fields declared in the manifest at build time);
 * after Run, the app gets the validated values as `platform.inputs`. Apps without inputs open directly.
 */
export default async function AppRunPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ in?: string; edit?: string; draft?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  const ctx = await getCtx();
  const app = await getRunnableApp(ctx, Number(id), { draft: sp.draft === "1" });
  if (!app) notFound();
  const period = await getPeriod();
  const settings = await getSettingsForDisplay(ctx, app.id, app.manifest);
  const history = await listAppRuns(ctx, app.id);
  await sql`update app_notifications set seen_at = now() where user_id = ${ctx.user.id} and app_id = ${app.id} and kind = 'app_published' and seen_at is null`;

  const inputs = app.manifest.inputs;
  const raw = decodeInputs(sp.in);
  const base0 = inputDefaults(ctx, app.manifest, period.asOf);
  // "direct" apps open straight to results with the defaults (own location, current period); inputs become filters.
  // If the defaults aren't enough to run (a required input with no default), fall back to asking first.
  const auto = !raw && opensDirect(app.manifest) ? resolveInputs(ctx, app.manifest, base0, period.asOf) : null;
  const resolved = raw ? resolveInputs(ctx, app.manifest, raw, period.asOf) : auto?.ok ? auto : null;
  const showForm = inputs.length > 0 && (!resolved || !resolved.ok || sp.edit === "1");
  const defaults = raw ? { ...base0, ...raw } : base0;
  const token = showForm ? null : await mintAppToken(ctx, app, { preview: app.isDraft });
  const base = `/apps/${app.id}?${app.isDraft ? "draft=1&" : ""}`;

  return (
    <>
      <header className="flex flex-wrap items-start justify-between gap-4 pb-5">
        <div className="flex items-start gap-3.5">
          <span className="mt-1 grid size-10 place-items-center rounded-lg bg-brand/12 text-brand"><AppIcon name={app.icon} size={20} /></span>
          <div>
            <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.02em]">{app.name}{app.isDraft && <span className="ml-2 align-middle text-sm font-normal text-warning">Draft</span>}</h1>
            <p className="mt-1 text-sm text-ink-2">{app.summary}</p>
            <p className="mt-0.5 text-xs text-ink-3">
              Built by {app.builder.name}, version {app.version.number}, updated {date(app.version.createdAt)}
            </p>
          </div>
        </div>
        {ctx.role === "corporate" && (
          <Button asChild variant="outline" size="sm"><Link href={`/apps/${app.id}/build`}><Pencil size={14} /> Edit in builder<LinkSpinner /></Link></Button>
        )}
      </header>

      {showForm ? (
        <Card className="gap-0 px-5 py-5 shadow-none">
          <h2 className="mb-4 text-[15px] font-semibold">What do you want to look at?</h2>
          <RunForm appId={app.id} inputs={inputs} defaults={defaults} locations={ctx.locations} dataThrough={period.asOf}
            errors={resolved && !resolved.ok ? resolved.errors : undefined} draft={app.isDraft} customCoordinates={ctx.role === "corporate"} />
        </Card>
      ) : (
        <>
          {inputs.length > 0 && resolved?.ok && (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-border bg-card px-4 py-2.5 text-[13px]">
              <span className="text-ink-3">{raw ? "You chose" : "Showing"}</span>
              {inputs.filter((d) => d.required || (resolved.values[d.key] !== "" && resolved.values[d.key] !== null)).map((d) => (
                <span key={d.key}><span className="text-ink-3">{d.label}: </span><span className="font-medium">{describeInput(d, resolved.values[d.key])}</span></span>
              ))}
              {/* An optional input left empty is easy to miss, and the app may be waiting for it: say so here. */}
              {inputs.filter((d) => !d.required && (resolved.values[d.key] === "" || resolved.values[d.key] === null || resolved.values[d.key] === undefined)).map((d) => (
                <span key={d.key}><span className="text-ink-3">{d.label}: </span><span className="text-ink-3 italic">not set</span></span>
              ))}
              {/* A real button, not a text link: this is the one control for changing what the app shows, and apps point people to it by name. */}
              <Button asChild variant="outline" size="sm" className="ml-auto">
                <Link href={`${base}edit=1&in=${encodeInputs(resolved.values)}`}><SlidersHorizontal size={14} /> Change<LinkSpinner /></Link>
              </Button>
            </div>
          )}
          <div className={inputs.length > 0 ? "mt-5" : ""}>
            <AppFrame versionId={app.version.id} token={token!} inputs={resolved?.ok ? encodeInputs(resolved.values) : undefined} />
          </div>
        </>
      )}

      <div className="mt-8">
        <h2 className="mb-2 text-xs font-medium text-ink-3">About this app</h2>
        <AppAbout manifest={app.manifest} settings={settings} role={ctx.role} dataThrough={period.asOf} />
      </div>

      <div className="mt-8">
        <AppRuns runs={history.runs} total={history.total} manifest={app.manifest} everyone={ctx.role === "corporate"} />
      </div>
    </>
  );
}
