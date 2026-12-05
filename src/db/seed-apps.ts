/**
 * Clears everything that belongs to mini apps. Nothing is seeded: every app in the product is created
 * through the builder (Apps → Build an app), so a fresh `npm run db:reset` starts with an empty Apps list.
 * Run after db:seed:  npm run db:seed-apps
 */
import "dotenv/config";
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL!, { max: 2, prepare: false });

async function main() {
  await sql`truncate apps, app_versions, app_audiences, app_records, app_runs, app_settings, app_messages, connections, connection_calls,
    app_feedback, app_feedback_replies, app_requests, escalations, agent_events, build_sessions, app_notifications restart identity cascade`;
  console.log("Mini apps cleared. Build the first one from Apps → Build an app.");
  await sql.end();
}
main().catch(async (e) => { console.error(e); await sql.end(); process.exit(1); });
