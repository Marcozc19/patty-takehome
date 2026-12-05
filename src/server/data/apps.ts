import "server-only";
import { client as sql } from "@/db";
import type { Ctx, Role } from "../context";
import { parseManifest, type Manifest } from "../apps/manifest";
import { signAppToken } from "../apps/token";

export type SidebarApp = { id: number; name: string; icon: string };

/** Published apps whose audience includes this user's role (and location, if targeted). */
export async function listSidebarApps(ctx: Ctx): Promise<SidebarApp[]> {
  const rows = await sql`
    select distinct a.id, a.name, a.icon, a.published_at from apps a
    join app_audiences au on au.app_id = a.id
    where a.tenant_id = ${ctx.tenantId} and a.status = 'published' and au.role = ${ctx.role}
      and (au.location_id is null or au.location_id in ${sql(ctx.locationIds)})
    order by a.published_at`;
  return rows.map((r) => ({ id: r.id, name: r.name, icon: r.icon }));
}

export type RunnableApp = {
  id: number; name: string; summary: string; icon: string; status: string;
  version: { id: number; number: number; createdAt: Date }; manifest: Manifest;
  builder: { id: number; name: string }; publishedAt: Date | null; isDraft: boolean;
};

/** Load an app for running. Users get the published version if they're in the audience; corporate may open drafts. */
export async function getRunnableApp(ctx: Ctx, appId: number, opts: { draft?: boolean } = {}): Promise<RunnableApp | null> {
  const [a] = await sql`
    select a.*, u.name as builder_name from apps a join users u on u.id = a.created_by
    where a.id = ${appId} and a.tenant_id = ${ctx.tenantId}`;
  if (!a) return null;
  const isCorp = ctx.role === "corporate";
  const wantDraft = opts.draft && isCorp && a.draft_version_id;
  if (!wantDraft) {
    if (a.status !== "published" || !a.published_version_id) return null;
    const [aud] = await sql`
      select 1 from app_audiences where app_id = ${appId} and role = ${ctx.role}
        and (location_id is null or location_id in ${sql(ctx.locationIds)}) limit 1`;
    if (!aud && !isCorp) return null;
  }
  const versionId = wantDraft ? a.draft_version_id : a.published_version_id;
  const [v] = await sql`select id, number, manifest, created_at from app_versions where id = ${versionId} and status = 'ready'`;
  if (!v) return null;
  return {
    id: a.id, name: a.name, summary: a.summary, icon: a.icon, status: a.status,
    version: { id: v.id, number: v.number, createdAt: v.created_at }, manifest: parseManifest(v.manifest),
    builder: { id: a.created_by, name: a.builder_name }, publishedAt: a.published_at, isDraft: Boolean(wantDraft),
  };
}

/**
 * Token for embedding an app. `viewAsUserId` lets corporate preview as another user of the same
 * tenant (read-only — enforced in the gateway). Corporate already sees a superset of GM data.
 */
export async function mintAppToken(ctx: Ctx, app: { id: number; version: { id: number } }, opts: { viewAsUserId?: number; preview?: boolean } = {}) {
  let sub = ctx.user.id;
  if (opts.viewAsUserId && opts.viewAsUserId !== ctx.user.id) {
    if (ctx.role !== "corporate") throw new Error("Only corporate can use View as");
    const [u] = await sql`select id from users where id = ${opts.viewAsUserId} and tenant_id = ${ctx.tenantId}`;
    if (!u) throw new Error("User not in tenant");
    sub = u.id;
  }
  return signAppToken({ appId: app.id, versionId: app.version.id, tenantId: ctx.tenantId, sub, actor: ctx.user.id, preview: Boolean(opts.preview) });
}

export async function getSettingsForDisplay(ctx: Ctx, appId: number, manifest: Manifest) {
  const rows = await sql`select location_id, values from app_settings where tenant_id = ${ctx.tenantId} and app_id = ${appId}`;
  const brand = rows.find((r) => r.location_id === null)?.values ?? {};
  const own = ctx.role !== "corporate" ? rows.find((r) => r.location_id === ctx.locationIds[0])?.values ?? {} : {};
  return manifest.settings.map((s) => ({ ...s, value: (s.perLocation && own[s.key] !== undefined ? own[s.key] : brand[s.key]) ?? s.default }));
}

/** Unseen "new app" notifications for the dashboard card. */
export async function getNewAppNotices(ctx: Ctx) {
  return sql`
    select n.id, n.app_id, n.body, a.name, a.icon, u.name as builder_name from app_notifications n
    join apps a on a.id = n.app_id join users u on u.id = a.created_by
    where n.user_id = ${ctx.user.id} and n.kind = 'app_published' and n.seen_at is null and a.status = 'published'
    order by n.created_at desc limit 3`;
}

export async function markNoticeSeen(ctx: Ctx, id: number) {
  await sql`update app_notifications set seen_at = now() where id = ${id} and user_id = ${ctx.user.id}`;
}

export type AppListItem = {
  id: number; name: string; summary: string; icon: string; status: string; builderName: string;
  publishedAt: Date | null; updatedAt: Date; hasDraft: boolean; inputCount: number; audience: string;
};

/** The "Apps" page: apps this user can use (published + in audience). Corporate also sees drafts. */
export async function listAppsForUser(ctx: Ctx): Promise<AppListItem[]> {
  const isCorp = ctx.role === "corporate";
  const rows = await sql`
    select a.id, a.name, a.summary, a.icon, a.status, a.published_at, a.updated_at, a.draft_version_id, a.published_version_id,
      u.name as builder_name, pv.manifest as published_manifest,
      (select string_agg(distinct case when au.location_id is null then au.role::text || ':all' else au.role::text || ':' || l.name end, ',')
         from app_audiences au left join locations l on l.id = au.location_id where au.app_id = a.id) as audience
    from apps a join users u on u.id = a.created_by
    left join app_versions pv on pv.id = a.published_version_id
    where a.tenant_id = ${ctx.tenantId} and a.status <> 'archived'
      and (${isCorp} or (a.status = 'published' and exists (
        select 1 from app_audiences au where au.app_id = a.id and au.role = ${ctx.role}
          and (au.location_id is null or au.location_id in ${sql(ctx.locationIds)}))))
    order by a.status = 'published' desc, a.updated_at desc`;
  return rows.map((r) => ({
    id: r.id, name: r.name, summary: r.summary, icon: r.icon, status: r.status, builderName: r.builder_name,
    publishedAt: r.published_at, updatedAt: r.updated_at,
    hasDraft: Boolean(r.draft_version_id && r.draft_version_id !== r.published_version_id),
    inputCount: Array.isArray(r.published_manifest?.inputs) ? r.published_manifest.inputs.length : 0,
    audience: describeAudience(r.audience),
  }));
}

function describeAudience(raw: string | null): string {
  if (!raw) return "Not published";
  const parts = raw.split(",");
  const corp = parts.some((p) => p.startsWith("corporate"));
  const NAMES: Record<string, string> = { gm: "GMs", agm: "assistant GMs", kitchen_manager: "kitchen managers" };
  const staff = Object.entries(NAMES).map(([role, label]) => {
    const mine = parts.filter((p) => p.startsWith(role + ":")).map((p) => p.slice(role.length + 1));
    return mine.includes("all") ? `all ${label}` : mine.length ? `${label} at ${mine.join(", ")}` : "";
  });
  return [corp ? "Corporate" : "", ...staff].filter(Boolean).join(" + ") || "Not published";
}

/** Everything the builder page needs. Corporate only. */
export async function getBuilderApp(ctx: Ctx, appId: number) {
  if (ctx.role !== "corporate") return null;
  const [a] = await sql`select * from apps where id = ${appId} and tenant_id = ${ctx.tenantId}`;
  if (!a) return null;
  const audiences = await sql`select role, location_id from app_audiences where app_id = ${appId}`;
  const versions = await sql`select id, number, created_at, notes from app_versions where app_id = ${appId} and status = 'ready' order by number desc limit 20`;
  return {
    id: a.id as number, name: a.name as string, summary: a.summary as string, icon: a.icon as string, status: a.status as string,
    draftVersionId: (a.draft_version_id as number) ?? null, publishedVersionId: (a.published_version_id as number) ?? null,
    audiences: audiences.map((r) => ({ role: r.role as Role, locationId: (r.location_id as number) ?? null })),
    versions: versions.map((v) => ({ id: v.id as number, number: v.number as number, createdAt: new Date(v.created_at).toISOString() })),
  };
}
