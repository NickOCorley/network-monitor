import path from "node:path";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { db } from "@/db";
import { config } from "@/lib/config";
import { loadOui } from "@/lib/oui";
import { loadSettings } from "@/lib/settings-store";
import { startScheduler } from "./scheduler";

/** Migrates the database (retrying while Postgres starts up), then starts the scheduler. */
export async function boot() {
  if (!process.env.DATABASE_URL) {
    console.error("[boot] DATABASE_URL is not set: the portal can't load data and the poller is off.");
    return;
  }
  const migrationsFolder = path.join(process.cwd(), "drizzle");
  for (let attempt = 1; ; attempt++) {
    try {
      await migrate(db(), { migrationsFolder });
      console.log("[boot] database migrated");
      break;
    } catch (err) {
      if (attempt >= 30) {
        console.error("[boot] database migration failed, giving up:", err);
        return;
      }
      console.warn(`[boot] database not ready (${(err as Error).message}), retrying in 2s…`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  await loadSettings(true);
  const vendors = await loadOui().catch(() => 0);
  console.log(`[boot] vendor list: ${vendors ? `${vendors} IEEE prefixes` : "built-in only until the first download"}`);
  if (config.pollerEnabled) startScheduler();
  else console.log("[boot] POLLER_ENABLED=false: not starting background jobs");
}
