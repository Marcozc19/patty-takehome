/**
 * `app_records` (all app-owned data) is partitioned by tenant: hash of tenant_id into 8 partitions. Every query on it
 * already filters by tenant, so Postgres reads one partition per call, and one busy organization's rows don't sit in
 * the same heap and indexes as everyone else's. Hash partitions need no new table when an organization signs up.
 *
 * drizzle-kit can't create partitioned tables, so this script owns the table. It is safe to run again:
 *  - no table yet                → creates it
 *  - an older, plain table       → creates the partitioned one, copies every row (same ids), drops the old one
 *  - already partitioned         → does nothing
 * Run after `drizzle-kit push` (it needs tenants, apps, locations and users to exist):  npm run db:push
 */
import "dotenv/config";
import postgres from "postgres";

const PARTITIONS = 8;
const sql = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false, onnotice: () => {} });

async function main() {
  const [t] = await sql`select c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = current_schema() and c.relname = 'app_records'`;
  if (t?.relkind === "p") { console.log("app_records is already partitioned by tenant."); return; }

  await sql.begin(async (tx) => {
    if (t) {
      // Move the old table and the names it holds out of the way.
      await tx`alter table app_records rename to app_records_old`;
      await tx`alter index if exists app_records_pkey rename to app_records_old_pkey`;
      await tx`alter index if exists app_records_scope_idx rename to app_records_old_scope_idx`;
      await tx`alter sequence if exists app_records_id_seq rename to app_records_old_id_seq`;
    }
    await tx`create table app_records (
      id serial,
      tenant_id integer not null references tenants(id),
      app_id integer not null references apps(id),
      collection text not null,
      location_id integer references locations(id),
      data jsonb not null,
      created_by integer not null references users(id),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      test boolean not null default false,
      primary key (tenant_id, id)
    ) partition by hash (tenant_id)`;
    for (let i = 0; i < PARTITIONS; i++) {
      await tx.unsafe(`create table app_records_p${i} partition of app_records for values with (modulus ${PARTITIONS}, remainder ${i})`);
    }
    await tx`create index app_records_scope_idx on app_records (tenant_id, app_id, collection, location_id)`;
    let copied = 0;
    if (t) {
      // Older tables may predate the `test` flag (preview data); keep it when it is there.
      const [hasTest] = await tx`select 1 from information_schema.columns
        where table_schema = current_schema() and table_name = 'app_records_old' and column_name = 'test'`;
      const res = await tx`insert into app_records (id, tenant_id, app_id, collection, location_id, data, created_by, created_at, updated_at, test)
        select id, tenant_id, app_id, collection, location_id, data, created_by, created_at, updated_at, ${hasTest ? tx`test` : tx`false`} from app_records_old`;
      copied = res.count;
      await tx`select setval(pg_get_serial_sequence('app_records', 'id'), (select coalesce(max(id), 0) + 1 from app_records), false)`;
      await tx`drop table app_records_old`;
    }
    console.log(t ? `app_records is now partitioned by tenant (${PARTITIONS} partitions, ${copied} records moved).` : `Created app_records, partitioned by tenant (${PARTITIONS} partitions).`);
  });
}

main().then(() => sql.end()).catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });
