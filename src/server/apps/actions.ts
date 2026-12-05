"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { client as sql } from "@/db";

/** JSON param (the drizzle client passes json values through unserialized, so stringify + cast). */
const j = (v: unknown) => sql`${JSON.stringify(v ?? null)}::jsonb`;
import { getCtx } from "../context";
import { saveConnection, removeConnection, getConnection, PROVIDERS } from "./connections";
import { GatewayError } from "./resources";
import { createSession, latestSession, logEvent, saveSession } from "../agent/session";
import { parseManifest } from "./manifest";
import { mintAppToken } from "../data/apps";
import { clearTestRecords } from "./store";

/** "Build an app": create a draft app + builder session holding the first request, then open the builder. */
export async function createAppAction(formData: FormData) {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") throw new Error("Only corporate can build apps.");
  const prompt = String(formData.get("prompt") ?? "").trim().slice(0, 4000);
  if (!prompt) redirect("/apps/new");
  const slug = `app-${Date.now().toString(36)}`;
  const [app] = await sql`insert into apps (tenant_id, slug, name, summary, icon, status, created_by)
    values (${ctx.tenantId}, ${slug}, 'New app', ${prompt.slice(0, 200)}, 'Sparkles', 'draft', ${ctx.user.id}) returning id`;
  const s = await createSession(ctx.tenantId, app.id, ctx.user.id);
  s.userRequest = prompt;
  await saveSession(s);
  redirect(`/apps/${app.id}/build?start=1`);
}

/** Open an existing app in the builder: seed a session from its latest version if it has none yet. */
export async function ensureSession(appId: number) {
  const ctx = await getCtx();
  const s = await latestSession(ctx.tenantId, appId);
  if (s) return s;
  const [a] = await sql`select draft_version_id, published_version_id from apps where id = ${appId} and tenant_id = ${ctx.tenantId}`;
  const vid = a?.draft_version_id ?? a?.published_version_id;
  if (!vid) return createSession(ctx.tenantId, appId, ctx.user.id);
  const [v] = await sql`select files, manifest from app_versions where id = ${vid}`;
  return createSession(ctx.tenantId, appId, ctx.user.id, { files: v.files, manifest: parseManifest(v.manifest) });
}

export type ActionResult = { ok: true } | { ok: false, error: string };

export async function connectAction(provider: string, mode: "managed" | "byok", key?: string): Promise<ActionResult> {
  const ctx = await getCtx();
  try {
    await saveConnection(ctx, provider, mode, key);
    revalidatePath("/apps");
    revalidatePath("/settings");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof GatewayError ? e.message : "Couldn't save the connection." };
  }
}

/** Settings → Connections: remove the organization's key for a service. Apps that use it stop getting live data. */
export async function disconnectAction(provider: string): Promise<ActionResult> {
  const ctx = await getCtx();
  try {
    await removeConnection(ctx, provider);
    revalidatePath("/apps");
    revalidatePath("/settings");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof GatewayError ? e.message : "Couldn't disconnect." };
  }
}

/** Removes everything saved during test runs in the builder's preview. Real records are never touched. */
export async function clearTestDataAction(appId: number): Promise<ActionResult & { removed?: number }> {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") return { ok: false, error: "Only corporate can do that." };
  const [a] = await sql`select id from apps where id = ${appId} and tenant_id = ${ctx.tenantId}`;
  if (!a) return { ok: false, error: "App not found." };
  return { ok: true, removed: await clearTestRecords(ctx.tenantId, appId) };
}

/** Fresh preview token for the builder (optionally "View as" another user). Anything saved with it is test data. */
export async function previewTokenAction(appId: number, versionId: number, viewAsUserId?: number): Promise<string> {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") throw new Error("Corporate only");
  const [v] = await sql`select v.id from app_versions v join apps a on a.id = v.app_id where v.id = ${versionId} and a.id = ${appId} and a.tenant_id = ${ctx.tenantId}`;
  if (!v) throw new Error("Unknown version");
  return mintAppToken(ctx, { id: appId, version: { id: versionId } }, { viewAsUserId, preview: true });
}

type LocationRole = "gm" | "agm" | "kitchen_manager";
/** `gm` = which locations' staff get the app; `roles` = which location roles (default: general managers only). */
export type Audience = { corporate: boolean; gm: "none" | "all" | number[]; roles?: LocationRole[] };

/** Publish: move the published pointer to the current draft, set who sees it, notify them. */
export async function publishAction(appId: number, audience: Audience): Promise<ActionResult> {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") return { ok: false, error: "Only corporate can publish." };
  const [a] = await sql`select * from apps where id = ${appId} and tenant_id = ${ctx.tenantId}`;
  if (!a) return { ok: false, error: "App not found." };
  const vid = a.draft_version_id ?? a.published_version_id;
  if (!vid) return { ok: false, error: "Build the app before publishing." };
  const [v] = await sql`select id, number, manifest from app_versions where id = ${vid} and status = 'ready'`;
  if (!v) return { ok: false, error: "The latest version didn't build." };
  const m = parseManifest(v.manifest);
  for (const c of m.connections) {
    // getConnection also covers platform-provided capabilities, which have no row of their own.
    if (!(await getConnection(ctx.tenantId, c))) {
      const label = PROVIDERS[c]?.label ?? c;
      // A platform-provided service has no key the builder could add, so "Connect it" would be a dead end.
      return { ok: false, error: PROVIDERS[c]?.keyOwner === "platform"
        ? `${label} isn't switched on yet, so this app only has sample data and can't be published. The Patty team switches it on; nothing for you to connect.`
        : `Connect ${label} before publishing. Until then the app only has sample data.` };
    }
  }
  const gmLocs: (number | null)[] = audience.gm === "all" ? [null] : audience.gm === "none" ? [] : audience.gm.filter((id) => ctx.locationIds.includes(id));
  const locRoles = (audience.roles ?? ["gm"]).filter((r): r is LocationRole => r === "gm" || r === "agm" || r === "kitchen_manager");
  if (gmLocs.length > 0 && locRoles.length === 0) return { ok: false, error: "Pick which location roles get the app." };
  if (!audience.corporate && gmLocs.length === 0) return { ok: false, error: "Pick at least one group of people." };

  await sql.begin(async (tx) => {
    await tx`update apps set status = 'published', published_version_id = ${v.id}, draft_version_id = ${v.id},
      name = ${m.name}, summary = ${m.summary}, icon = ${m.icon}, published_at = coalesce(published_at, now()), updated_at = now()
      where id = ${appId}`;
    await tx`delete from app_audiences where app_id = ${appId}`;
    if (audience.corporate) await tx`insert into app_audiences (tenant_id, app_id, role, location_id) values (${ctx.tenantId}, ${appId}, 'corporate', null)`;
    for (const role of locRoles) for (const l of gmLocs) await tx`insert into app_audiences (tenant_id, app_id, role, location_id) values (${ctx.tenantId}, ${appId}, ${role}, ${l})`;
    const users = await tx`select id from users where tenant_id = ${ctx.tenantId} and id <> ${ctx.user.id} and (
      (${audience.corporate} and role = 'corporate') or
      (role::text in ${tx(locRoles.length ? locRoles : ["-"])} and ${gmLocs.length > 0} and (${gmLocs.includes(null)} or location_id in ${tx(gmLocs.filter((x): x is number => x !== null).concat([-1]))})))`;
    await tx`delete from app_notifications where app_id = ${appId} and kind = 'app_published' and seen_at is null`;
    for (const u of users) await tx`insert into app_notifications (tenant_id, user_id, app_id, kind, body) values (${ctx.tenantId}, ${u.id}, ${appId}, 'app_published', ${m.summary})`;
  });
  await clearTestRecords(ctx.tenantId, appId); // the team starts with a clean app: nothing left over from test runs
  const s = await latestSession(ctx.tenantId, appId);
  if (s) { s.state = "published"; await saveSession(s); await logEvent(s.id, "notice", { text: `Published version ${v.number}` }); }
  revalidatePath("/", "layout");
  return { ok: true };
}

export async function unpublishAction(appId: number): Promise<ActionResult> {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") return { ok: false, error: "Only corporate can do that." };
  await sql`update apps set status = 'draft', updated_at = now() where id = ${appId} and tenant_id = ${ctx.tenantId}`;
  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * Delete an app (draft or published) for good: its versions, builder conversation, saved records, settings, audience,
 * feedback and call log go with it. Requests from the team and hand-offs to the Patty team are kept, unlinked from the app.
 * One statement, so it either all happens or none of it does (the links between these tables are checked at the end).
 */
export async function deleteAppAction(appId: number): Promise<ActionResult> {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") return { ok: false, error: "Only corporate can delete apps." };
  const [a] = await sql`select id from apps where id = ${appId} and tenant_id = ${ctx.tenantId}`;
  if (!a) return { ok: false, error: "App not found." };
  try {
    await deleteApps(ctx.tenantId, [appId]);
  } catch (e) {
    console.error("deleteAppAction", e);
    return { ok: false, error: "Couldn't delete the app. Nothing was removed." };
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * Drafts that never reached a first build (no version saved), e.g. from pressing "Start building" and leaving.
 * Ones the builder touched in the last 30 minutes are left alone, so a build in progress is never removed.
 */
async function unbuiltDraftIds(tenantId: number): Promise<number[]> {
  const rows = await sql`select a.id from apps a
    where a.tenant_id = ${tenantId} and a.status = 'draft' and a.draft_version_id is null and a.published_version_id is null
      and not exists (select 1 from app_versions v where v.app_id = a.id)
      and not exists (select 1 from build_sessions s where s.app_id = a.id and s.updated_at > now() - interval '30 minutes')
      and a.created_at < now() - interval '30 minutes'`;
  return rows.map((r) => r.id as number);
}

/** Apps page: clear every unbuilt draft in one go. Returns how many were removed. */
export async function deleteUnbuiltDraftsAction(): Promise<{ ok: true; deleted: number } | { ok: false; error: string }> {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") return { ok: false, error: "Only corporate can delete apps." };
  try {
    const ids = await unbuiltDraftIds(ctx.tenantId);
    if (ids.length) await deleteApps(ctx.tenantId, ids);
    revalidatePath("/", "layout");
    return { ok: true, deleted: ids.length };
  } catch (e) {
    console.error("deleteUnbuiltDraftsAction", e);
    return { ok: false, error: "Couldn't delete the drafts. Nothing was removed." };
  }
}

/** Remove apps and everything that hangs off them, all or nothing. Callers have already checked who is asking. */
async function deleteApps(tenantId: number, ids: number[]) {
  const [t] = await sql`select to_regclass('public.app_runs') is not null as has_runs`;
  await sql.begin(async (tx) => {
    if (t.has_runs) await tx`delete from app_runs where app_id in ${tx(ids)}`;
    await tx`
      with ev as (delete from agent_events where session_id in (select id from build_sessions where app_id in ${tx(ids)})),
           bs as (delete from build_sessions where app_id in ${tx(ids)}),
           fr as (delete from app_feedback_replies where feedback_id in (select id from app_feedback where app_id in ${tx(ids)})),
           fb as (delete from app_feedback where app_id in ${tx(ids)}),
           au as (delete from app_audiences where app_id in ${tx(ids)}),
           ms as (delete from app_messages where app_id in ${tx(ids)}),
           rc as (delete from app_records where app_id in ${tx(ids)}),
           st as (delete from app_settings where app_id in ${tx(ids)}),
           cc as (delete from connection_calls where app_id in ${tx(ids)}),
           nt as (delete from app_notifications where app_id in ${tx(ids)}),
           rq as (update app_requests set app_id = null where app_id in ${tx(ids)}),
           es as (update escalations set app_id = null where app_id in ${tx(ids)}),
           vs as (delete from app_versions where app_id in ${tx(ids)})
      delete from apps where id in ${tx(ids)} and tenant_id = ${tenantId}`;
  });
}

/**
 * Settings (corporate): brand-level values, plus overrides for single restaurants on settings the plan marks as
 * "can differ by restaurant". `overrides` is locationId → key → value; an empty value removes that override.
 * Overrides that aren't passed are kept as they are.
 */
export async function saveSettingsAction(appId: number, values: Record<string, string | number | boolean>, overrides?: Record<string, Record<string, string | number | boolean | null>>): Promise<ActionResult> {
  const ctx = await getCtx();
  if (ctx.role !== "corporate") return { ok: false, error: "Only corporate can change settings." };
  const [a] = await sql`select draft_version_id, published_version_id from apps where id = ${appId} and tenant_id = ${ctx.tenantId}`;
  const vid = a?.draft_version_id ?? a?.published_version_id;
  if (!vid) return { ok: false, error: "Build the app first." };
  const [v] = await sql`select manifest from app_versions where id = ${vid}`;
  const m = parseManifest(v.manifest);
  const clean: Record<string, string | number | boolean> = {};
  for (const def of m.settings) {
    const raw = values[def.key];
    if (raw === undefined) continue;
    if (def.type === "number") {
      const n = Number(raw);
      if (!Number.isFinite(n) || (def.min !== undefined && n < def.min) || (def.max !== undefined && n > def.max)) return { ok: false, error: `${def.label} is out of range.` };
      clean[def.key] = n;
    } else if (def.type === "boolean") clean[def.key] = Boolean(raw);
    else clean[def.key] = String(raw).slice(0, 200);
  }
  const [row] = await sql`select id, values from app_settings where app_id = ${appId} and location_id is null`;
  if (row) await sql`update app_settings set values = ${j({ ...row.values, ...clean })}, updated_by = ${ctx.user.id}, updated_at = now() where id = ${row.id}`;
  else await sql`insert into app_settings (tenant_id, app_id, location_id, values, updated_by) values (${ctx.tenantId}, ${appId}, null, ${j(clean)}, ${ctx.user.id})`;

  for (const [locKey, vals] of Object.entries(overrides ?? {})) {
    const locationId = Number(locKey);
    const loc = ctx.locations.find((l) => l.id === locationId);
    if (!loc) return { ok: false, error: "That restaurant isn't one of yours." };
    const next: Record<string, string | number | boolean> = {};
    for (const def of m.settings) {
      if (!def.perLocation) continue;
      const raw = vals[def.key];
      if (raw === undefined || raw === null || raw === "") continue; // no override: use the value for everyone
      if (def.type === "number") {
        const n = Number(raw);
        if (!Number.isFinite(n) || (def.min !== undefined && n < def.min) || (def.max !== undefined && n > def.max)) return { ok: false, error: `${def.label} for ${loc.name} is out of range.` };
        next[def.key] = n;
      } else if (def.type === "boolean") next[def.key] = Boolean(raw);
      else next[def.key] = String(raw).slice(0, 200);
    }
    const [locRow] = await sql`select id from app_settings where tenant_id = ${ctx.tenantId} and app_id = ${appId} and location_id = ${locationId}`;
    if (!Object.keys(next).length) { if (locRow) await sql`delete from app_settings where id = ${locRow.id}`; }
    else if (locRow) await sql`update app_settings set values = ${j(next)}, updated_by = ${ctx.user.id}, updated_at = now() where id = ${locRow.id}`;
    else await sql`insert into app_settings (tenant_id, app_id, location_id, values, updated_by) values (${ctx.tenantId}, ${appId}, ${locationId}, ${j(next)}, ${ctx.user.id})`;
  }
  revalidatePath(`/apps/${appId}`);
  return { ok: true };
}

/** GM "Request a tool" → app_requests, which corporate sees on the Apps page. */
export async function requestToolAction(formData: FormData) {
  const ctx = await getCtx();
  const title = String(formData.get("title") ?? "").trim().slice(0, 120);
  const body = String(formData.get("body") ?? "").trim().slice(0, 2000);
  if (!title) redirect("/apps/request");
  await sql`insert into app_requests (tenant_id, user_id, location_id, title, body) values (${ctx.tenantId}, ${ctx.user.id}, ${ctx.role !== "corporate" ? ctx.locationIds[0] : null}, ${title}, ${body})`;
  redirect("/apps/request?sent=1");
}
