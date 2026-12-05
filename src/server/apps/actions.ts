"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { client as sql } from "@/db";

/** JSON param (the drizzle client passes json values through unserialized, so stringify + cast). */
const j = (v: unknown) => sql`${JSON.stringify(v ?? null)}::jsonb`;
import { getCtx } from "../context";
import { saveConnection, PROVIDERS } from "./connections";
import { GatewayError } from "./resources";
import { createSession, latestSession, logEvent, saveSession } from "../agent/session";
import { parseManifest } from "./manifest";
import { mintAppToken } from "../data/apps";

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
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof GatewayError ? e.message : "Couldn't save the connection." };
  }
}

/** Fresh preview token for the builder (optionally "View as" another user; read-only in that case). */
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
    const [conn] = await sql`select 1 from connections where tenant_id = ${ctx.tenantId} and provider = ${c}`;
    if (!conn) return { ok: false, error: `Connect ${PROVIDERS[c]?.label ?? c} before publishing. Until then the app only has sample data.` };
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

/** Brand-level settings (corporate). Per-location overrides are kept as they are. */
export async function saveSettingsAction(appId: number, values: Record<string, string | number | boolean>): Promise<ActionResult> {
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
