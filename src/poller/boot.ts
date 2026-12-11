import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { db } from "@/db";
import { config } from "@/lib/config";
import { loadOui } from "@/lib/oui";
import { adminExists, setupCode } from "@/lib/auth";
import { secretProblems } from "@/lib/secrets-check";
import { loadSettings } from "@/lib/settings-store";
import { STATE_DIR } from "@/lib/updates";
import { startScheduler } from "./scheduler";

/** Migrates the database (retrying while Postgres starts up), then starts the scheduler. */
export async function boot() {
  if (!process.env.DATABASE_URL) {
    console.error("[boot] DATABASE_URL is not set: the portal can't load data and the poller is off.");
    return;
  }
  const problems = secretProblems();
  if (problems.length) {
    for (const p of problems) console.error(`[boot] refusing to start: ${p}`);
    console.error("[boot] Generate new values with: openssl rand -hex 32. On a server, deploy/install.sh makes them for you.");
    process.exit(1);
  }
  if (process.env.ADMIN_PASSWORD) console.warn("[boot] ADMIN_PASSWORD is no longer used: the admin account is created on the /setup page. Remove it from .env.");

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
  await announceSetup();
  const vendors = await loadOui().catch(() => 0);
  console.log(`[boot] vendor list: ${vendors ? `${vendors} IEEE prefixes` : "built-in only until the first download"}`);
  if (config.pollerEnabled) {
    startScheduler();
    // Right after an update the portal has just restarted: report how it went without waiting.
    if (STATE_DIR) setTimeout(() => void import("./updates").then((m) => m.updatesJob()).catch(() => {}), 15_000);
  }
  else console.log("[boot] POLLER_ENABLED=false: not starting background jobs");
}

/** Until the admin account exists, prints the one-time setup code (and leaves it for the host CLI). */
async function announceSetup() {
  const file = STATE_DIR ? path.join(STATE_DIR, "app", "setup-code") : "";
  if (await adminExists().catch(() => true)) {
    if (file) await rm(file, { force: true }).catch(() => {});
    return;
  }
  const code = setupCode();
  console.log(`[setup] No admin account yet. Open /setup in a browser and enter this setup code: ${code}`);
  if (file) await writeFile(file, `${code}\n`, { mode: 0o600 }).catch(() => {});
}
