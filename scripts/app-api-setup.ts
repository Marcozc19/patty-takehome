/**
 * Sets up the safety layer for app queries in the database. Adds only; changes no existing table, and is safe to re-run.
 *   - role `app_reader`: no login, no rights on the platform's tables
 *   - schema `app_api`: one view per entry in src/server/apps/query-catalog.ts, each limiting rows to the tenant,
 *     locations and role the gateway sets for the transaction
 *   - `app_reader` may read those views and nothing else
 *
 * Run:    npx tsx scripts/app-api-setup.ts
 * Remove: npx tsx scripts/app-api-setup.ts --remove
 */
import "dotenv/config";
import postgres from "postgres";
import { API_SCHEMA, READER_ROLE, VIEWS, viewSql } from "../src/server/apps/query-catalog";

const sql = postgres(process.env.DATABASE_URL!, { prepare: false, onnotice: () => {} });

async function main() {
  if (process.argv.includes("--remove")) {
    await sql.unsafe(`drop schema if exists ${API_SCHEMA} cascade`);
    const [r] = await sql`select 1 as x from pg_roles where rolname = ${READER_ROLE}`;
    if (r) { await sql.unsafe(`drop owned by ${READER_ROLE}`); await sql.unsafe(`drop role ${READER_ROLE}`); }
    console.log("Removed the app_api schema and the app_reader role.");
    return sql.end();
  }

  await sql.begin(async (tx) => {
    const [r] = await tx`select 1 as x from pg_roles where rolname = ${READER_ROLE}`;
    if (!r) await tx.unsafe(`create role ${READER_ROLE} nologin noinherit`);
    // Lets the app's own connection step down to app_reader for the length of one transaction.
    await tx.unsafe(`grant ${READER_ROLE} to current_user`);

    await tx.unsafe(`drop schema if exists ${API_SCHEMA} cascade`);
    await tx.unsafe(`create schema ${API_SCHEMA}`);
    // Who is asking. Unset means no tenant and no locations, so every view is empty.
    await tx.unsafe(`create function ${API_SCHEMA}.tenant_id() returns integer language sql stable as $$ select nullif(current_setting('app.tenant_id', true), '')::integer $$`);
    await tx.unsafe(`create function ${API_SCHEMA}.location_ids() returns integer[] language sql stable as $$ select coalesce(string_to_array(nullif(current_setting('app.location_ids', true), ''), ',')::integer[], '{}') $$`);
    await tx.unsafe(`create function ${API_SCHEMA}.is_corporate() returns boolean language sql stable as $$ select coalesce(current_setting('app.role', true), '') = 'corporate' $$`);
    for (const v of VIEWS) await tx.unsafe(viewSql(v));

    await tx.unsafe(`revoke all on schema public from ${READER_ROLE}`);
    await tx.unsafe(`revoke all on all tables in schema public from ${READER_ROLE}`);
    await tx.unsafe(`revoke all on schema ${API_SCHEMA} from public`);
    await tx.unsafe(`grant usage on schema ${API_SCHEMA} to ${READER_ROLE}`);
    await tx.unsafe(`grant select on all tables in schema ${API_SCHEMA} to ${READER_ROLE}`);
    await tx.unsafe(`grant execute on all functions in schema ${API_SCHEMA} to ${READER_ROLE}`);
  });
  console.log(`Created role ${READER_ROLE} and ${VIEWS.length} views in schema ${API_SCHEMA}: ${VIEWS.map((v) => v.name).join(", ")}`);
  await sql.end();
}
main().catch(async (e) => { console.error("FAILED:", (e as Error).message); await sql.end(); process.exit(1); });
