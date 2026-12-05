import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const globalForDb = globalThis as unknown as { pgClient?: ReturnType<typeof postgres> };

/**
 * On serverless hosts every function instance opens its own pool, which quickly uses up Supabase's session pooler
 * (port 5432, 15 clients in total: "max clients reached in session mode"). There we use the transaction pooler on the
 * same host (port 6543, connections are shared per statement), a small pool, and let idle connections go.
 * `prepare: false` is what makes the transaction pooler safe to use.
 */
function connect() {
  let url = process.env.DATABASE_URL!;
  const serverless = Boolean(process.env.VERCEL);
  if (serverless) {
    try {
      const u = new URL(url);
      if (u.hostname.endsWith(".pooler.supabase.com") && (u.port === "5432" || u.port === "")) { u.port = "6543"; url = u.toString(); }
    } catch { /* not a URL we understand: use it as given */ }
  }
  return postgres(url, { max: serverless ? 3 : 10, idle_timeout: serverless ? 10 : 30, prepare: false });
}

export const client = globalForDb.pgClient ?? connect();
if (process.env.NODE_ENV !== "production") globalForDb.pgClient = client;

export const db = drizzle(client, { schema });
export { schema };
