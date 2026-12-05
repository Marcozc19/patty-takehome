import "dotenv/config";
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: { url: process.env.DATABASE_URL! },
  // app_records is partitioned by tenant and owned by scripts/migrate-app-records.ts. Without this, push would see
  // its partitions as unknown tables and drop them.
  tablesFilter: ["!app_records*"],
});
