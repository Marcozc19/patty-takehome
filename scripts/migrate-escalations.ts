/**
 * One-off: the first version of `escalations` had (reason, summary). The harness version has different columns,
 * which makes `drizzle-kit push` ask an interactive rename question. Escalations are only demo data, so drop the old
 * table if it's still the old shape and let push recreate it.
 */
import "dotenv/config";
import postgres from "postgres";
const sql = postgres(process.env.DATABASE_URL!, { max: 1 });
(async () => {
  const [old] = await sql`select 1 from information_schema.columns where table_name = 'escalations' and column_name = 'reason'`;
  if (old) { await sql`drop table escalations`; console.log("Dropped old escalations table (will be recreated)."); }
  await sql.end();
})();
