import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { client as sql } from "@/db";

/** corporate sees every location of the brand; the three location roles see only their own location. */
export type Role = "corporate" | "gm" | "agm" | "kitchen_manager";
export const LOCATION_ROLES = ["gm", "agm", "kitchen_manager"] as const;
export const ROLE_LABEL: Record<Role, string> = { corporate: "Corporate", gm: "General managers", agm: "Assistant GMs", kitchen_manager: "Kitchen managers" };

export type Ctx = {
  user: { id: number; name: string; title: string; email: string; role: Role };
  tenant: { id: number; name: string; slug: string; cuisine: string; accentColor: string };
  role: Role;
  tenantId: number;
  /** Locations this user may see. Corporate → all tenant locations; GM → their own. */
  locationIds: number[];
  locations: { id: number; name: string; address: string; city: string; lat: number; lng: number }[];
};

export const USER_COOKIE = "uid";

/**
 * The single source of "who is asking". Every data function takes this ctx and
 * scopes by ctx.tenantId + ctx.locationIds. (Later: the mini-app gateway builds the
 * same ctx from the app's scoped token, so apps see exactly what their user sees.)
 */
export const getCtx = cache(async (): Promise<Ctx> => {
  const jar = await cookies();
  const uid = Number(jar.get(USER_COOKIE)?.value);
  const ctx = Number.isFinite(uid) && uid > 0 ? await ctxForUser(uid) : null;
  if (ctx) return ctx;
  const [first] = await sql`select id from users where role = 'corporate' order by id limit 1`;
  return (await ctxForUser(first.id))!;
});

/**
 * Build the permission context for a user id. Used by getCtx (cookie session) and by the
 * mini-app gateway (from a verified app token) — so apps get exactly the user's permissions.
 */
export async function ctxForUser(userId: number): Promise<Ctx | null> {
  const [user] = await sql`select * from users where id = ${userId}`;
  if (!user) return null;
  const [tenant] = await sql`select * from tenants where id = ${user.tenant_id}`;
  const locations = await sql`
    select id, name, address, city, lat, lng from locations
    where tenant_id = ${tenant.id}
      ${user.role !== "corporate" ? sql`and id = ${user.location_id}` : sql``}
    order by id`;
  return {
    user: { id: user.id, name: user.name, title: user.title, email: user.email, role: user.role },
    tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug, cuisine: tenant.cuisine, accentColor: tenant.accent_color },
    role: user.role,
    tenantId: tenant.id,
    locationIds: locations.map((l) => l.id as number),
    locations: locations.map((l) => ({ id: l.id, name: l.name, address: l.address, city: l.city, lat: l.lat, lng: l.lng })),
  };
}

/** Narrow to one location if requested — only if it's within the user's scope. */
export function scopeLocations(ctx: Ctx, requested?: string | number | null): number[] {
  if (requested === undefined || requested === null || requested === "" || requested === "all") return ctx.locationIds;
  const id = Number(requested);
  return ctx.locationIds.includes(id) ? [id] : [];
}

export class ForbiddenError extends Error {}
export function requireCorporate(ctx: Ctx) {
  if (ctx.role !== "corporate") throw new ForbiddenError("Corporate access required");
}
