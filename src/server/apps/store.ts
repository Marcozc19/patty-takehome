import "server-only";
import Ajv, { type ValidateFunction } from "ajv";
import { client as sql } from "@/db";
import type { Ctx } from "../context";
import type { Manifest, CollectionAccess } from "./manifest";
import { GatewayError } from "./resources";

/**
 * App-owned data in the shared `app_records` table, partitioned by tenant (scripts/migrate-app-records.ts).
 * Every statement here names the tenant, so Postgres only touches that tenant's partition.
 * Isolation: (tenant_id, app_id, collection) always come from the verified token, never the app.
 * Visibility mirrors the platform: GM → own location + brand-level records; corporate → all.
 * Test runs (the builder's preview): everything saved is marked `test`. A test run sees real and test records and
 * may only change test ones; the published app never sees test records. So a builder can try every role's saves
 * without anything reaching the team, and the test data can be cleared in one go (clearTestRecords).
 */
const ajv = new Ajv({ allErrors: true, strict: false });
const validators = new Map<string, ValidateFunction>();

function validator(versionKey: string, manifest: Manifest, collection: string) {
  const key = `${versionKey}:${collection}`;
  let v = validators.get(key);
  if (!v) {
    const def = manifest.collections.find((c) => c.name === collection);
    if (!def) throw new GatewayError(`Collection "${collection}" is not declared in this app's plan.`);
    v = ajv.compile(def.schema);
    validators.set(key, v);
  }
  return v;
}

function check(v: ValidateFunction, data: unknown) {
  if (!v(data)) throw new GatewayError(`Invalid record: ${ajv.errorsText(v.errors, { dataVar: "record" })}`);
}

const MAX_RECORDS_PER_COLLECTION = 10_000;
const MAX_RECORD_BYTES = 20_000;

type Scope = { ctx: Ctx; appId: number; versionKey: string; manifest: Manifest; /** true in the builder's preview */ test?: boolean };

const shape = (r: Record<string, unknown>) => ({
  ...(r.data as object), id: r.id, locationId: r.location_id, createdById: r.created_by, createdByName: r.created_by_name,
  createdAt: new Date(r.created_at as string).toISOString(), updatedAt: new Date(r.updated_at as string).toISOString(),
});

const ROLE_NAME = { corporate: "corporate", gm: "general managers", agm: "assistant GMs", kitchen_manager: "kitchen managers" } as const;

/** The approved write rule for this user's role on this collection (assistant GM / kitchen manager fall back to the GM rule). */
function accessFor(s: Scope, collection: string) {
  const def = s.manifest.collections.find((c) => c.name === collection);
  if (!def) throw new GatewayError(`Collection "${collection}" is not declared in this app's plan.`);
  const access: CollectionAccess = def.access;
  const role = s.ctx.role;
  const rule = role === "corporate" ? access.corporate : access[role] ?? access.gm;
  const mayEdit = (field: string) => !access.restrictedFields[field] || access.restrictedFields[field].roles.includes(role);
  return { rule, access, mayEdit };
}

function requireWrite(s: Scope, level: "none" | "own" | "all", record: { created_by: number }, verb: string) {
  if (level === "none") throw new GatewayError(`In this app, ${ROLE_NAME[s.ctx.role]} can't ${verb} these records.`);
  if (level === "own" && record.created_by !== s.ctx.user.id) throw new GatewayError(`You can only ${verb} records you created.`);
}

async function visibleRecord({ ctx, appId, test }: Scope, collection: string, id: number) {
  const [r] = await sql`
    select * from app_records where id = ${id} and tenant_id = ${ctx.tenantId} and app_id = ${appId} and collection = ${collection}
      and (location_id is null or location_id in ${sql(ctx.locationIds)})`;
  if (!r || (r.test && !test)) throw new GatewayError("Record not found.");
  if (test && !r.test) throw new GatewayError("This is a real record, so a test run can't change it. Add a test record and change that one instead.");
  if (r.location_id === null && ctx.role !== "corporate") throw new GatewayError("Only corporate can change brand-level records.");
  return r;
}

export const store = {
  async list(s: Scope, p: { collection: string; where?: Record<string, unknown>; locationId?: number; limit?: number }) {
    validator(s.versionKey, s.manifest, p.collection);
    const ids = p.locationId !== undefined ? s.ctx.locationIds.filter((id) => id === Number(p.locationId)) : s.ctx.locationIds;
    const rows = await sql`
      select r.*, u.name as created_by_name from app_records r join users u on u.id = r.created_by
      where r.tenant_id = ${s.ctx.tenantId} and r.app_id = ${s.appId} and r.collection = ${p.collection}
        and (${p.locationId !== undefined ? sql`false` : sql`r.location_id is null`} or r.location_id in ${sql(ids.length ? ids : [-1])})
        ${s.test ? sql`` : sql`and r.test = false`}
        ${p.where && Object.keys(p.where).length ? sql`and r.data @> ${JSON.stringify(p.where)}::jsonb` : sql``}
      order by r.created_at desc limit ${Math.min(Number(p.limit ?? 500), 1000)}`;
    return rows.map(shape);
  },

  async insert(s: Scope, p: { collection: string; data: unknown; locationId?: number | null }) {
    const v = validator(s.versionKey, s.manifest, p.collection);
    const { rule, access, mayEdit } = accessFor(s, p.collection);
    if (!rule.insert) throw new GatewayError(`In this app, ${ROLE_NAME[s.ctx.role]} can't add these records.`);
    if (p.data && typeof p.data === "object" && !Array.isArray(p.data)) {
      // Fields this role may not set are forced to their approved starting value (or dropped), whatever the app sent.
      const data = { ...(p.data as Record<string, unknown>) };
      for (const [field, r] of Object.entries(access.restrictedFields)) {
        if (mayEdit(field)) continue;
        if (r.insertValue !== undefined) data[field] = r.insertValue; else delete data[field];
      }
      p = { ...p, data };
    }
    check(v, p.data);
    if (JSON.stringify(p.data).length > MAX_RECORD_BYTES) throw new GatewayError("Record too large (max 20 KB).");
    let locationId: number | null;
    if (s.ctx.role !== "corporate") locationId = s.ctx.locationIds[0];
    else if (p.locationId === null || p.locationId === undefined) locationId = null;
    else if (s.ctx.locationIds.includes(Number(p.locationId))) locationId = Number(p.locationId);
    else throw new GatewayError(`Location ${p.locationId} is not available to this user.`);
    const [{ n }] = await sql`select count(*)::int as n from app_records where tenant_id = ${s.ctx.tenantId} and app_id = ${s.appId} and collection = ${p.collection}`;
    if (n >= MAX_RECORDS_PER_COLLECTION) throw new GatewayError("This collection is full (10,000 records).");
    const [r] = await sql`
      insert into app_records (tenant_id, app_id, collection, location_id, data, created_by, test)
      values (${s.ctx.tenantId}, ${s.appId}, ${p.collection}, ${locationId}, ${JSON.stringify(p.data)}::jsonb, ${s.ctx.user.id}, ${Boolean(s.test)})
      returning *, ${s.ctx.user.name}::text as created_by_name`;
    return shape(r);
  },

  async update(s: Scope, p: { collection: string; id: number; patch: Record<string, unknown> }) {
    const v = validator(s.versionKey, s.manifest, p.collection);
    const r = await visibleRecord(s, p.collection, Number(p.id));
    const { rule, mayEdit } = accessFor(s, p.collection);
    requireWrite(s, rule.update, r as never, "change");
    for (const [field, value] of Object.entries(p.patch ?? {})) {
      if (!mayEdit(field) && JSON.stringify(value) !== JSON.stringify((r.data as Record<string, unknown>)[field]))
        throw new GatewayError(`In this app, ${ROLE_NAME[s.ctx.role]} can't change "${field}".`);
    }
    const next = { ...(r.data as object), ...p.patch };
    check(v, next);
    const [u] = await sql`
      update app_records set data = ${JSON.stringify(next)}::jsonb, updated_at = now() where id = ${r.id} and tenant_id = ${s.ctx.tenantId}
      returning *, (select name from users where id = app_records.created_by) as created_by_name`;
    return shape(u);
  },

  async remove(s: Scope, p: { collection: string; id: number }) {
    validator(s.versionKey, s.manifest, p.collection);
    const r = await visibleRecord(s, p.collection, Number(p.id));
    requireWrite(s, accessFor(s, p.collection).rule.remove, r as never, "delete");
    await sql`delete from app_records where id = ${r.id} and tenant_id = ${s.ctx.tenantId}`;
    return null;
  },
};

/** Test data saved from the builder's preview: how much there is, and removing it. */
export async function countTestRecords(tenantId: number, appId: number) {
  const [{ n }] = await sql`select count(*)::int as n from app_records where tenant_id = ${tenantId} and app_id = ${appId} and test`;
  return n as number;
}
export async function clearTestRecords(tenantId: number, appId: number) {
  const rows = await sql`delete from app_records where tenant_id = ${tenantId} and app_id = ${appId} and test returning id`;
  return rows.length;
}

/** Settings: manifest defaults ← brand values ← per-location overrides (only for perLocation settings). */
export async function resolveSettings(ctx: Ctx, appId: number, manifest: Manifest) {
  const defaults = Object.fromEntries(manifest.settings.map((s) => [s.key, s.default]));
  const rows = await sql`select location_id, values from app_settings where tenant_id = ${ctx.tenantId} and app_id = ${appId}`;
  const known = new Set(manifest.settings.map((s) => s.key));
  const perLoc = new Set(manifest.settings.filter((s) => s.perLocation).map((s) => s.key));
  const pick = (o: Record<string, unknown>, keys: Set<string>) => Object.fromEntries(Object.entries(o).filter(([k]) => keys.has(k)));
  const brandRow = rows.find((r) => r.location_id === null);
  const brand = { ...defaults, ...(brandRow ? pick(brandRow.values, known) : {}) };
  const byLocation: Record<string, Record<string, unknown>> = {};
  for (const r of rows) if (r.location_id !== null && ctx.locationIds.includes(r.location_id)) byLocation[r.location_id] = pick(r.values, perLoc);
  return { brand, byLocation };
}
