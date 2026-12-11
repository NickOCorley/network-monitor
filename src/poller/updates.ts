/**
 * "updates" job: reads what the host updater reports, logs install results as events, and asks the
 * host to install a newer version when automatic updates are on and it's the chosen hour.
 */
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import { config } from "@/lib/config";
import { loadSettings, portalValue } from "@/lib/settings-store";
import { readInstalling, readResult, readResults, readStatus, requestCheck, requestInstall, STATE_DIR } from "@/lib/updates";
import { APP_VERSION, compareVersions } from "@/lib/version";
import { logEvent } from "./inventory";

/** Settings row remembering the last install result already logged (not a portal setting). */
const LOGGED_KEY = "_UPDATE_RESULT_LOGGED";
const state = globalThis as unknown as { __nmAutoUpdateAt?: number; __nmCheckAt?: number };

export async function updatesJob(): Promise<string> {
  if (!STATE_DIR) return "Not installed with the updater";
  const [status, result, installing, history] = await Promise.all([readStatus(), readResult(), readInstalling(), readResults()]);

  // Log every result not logged yet (timestamps are ISO, so they compare as text).
  const logged = portalValue(LOGGED_KEY) ?? "";
  const fresh = history.filter((r) => r.at > logged);
  for (const r of fresh) {
    await logEvent({
      label: "Updates",
      type: "changed",
      severity: r.ok ? "ok" : "bad",
      message: r.ok ? `Updated from ${r.from} to ${r.to}` : `Update to ${r.to} failed: ${r.message}`,
    });
  }
  if (fresh.length) {
    const at = fresh[fresh.length - 1]!.at;
    await db()
      .insert(settings)
      .values({ key: LOGGED_KEY, value: at })
      .onConflictDoUpdate({ target: settings.key, set: { value: at, updatedAt: sql`now()` } });
    await loadSettings(true);
  }

  if (!status) {
    // The host writes status.json on its first check; ask for one now and then.
    if (!state.__nmCheckAt || Date.now() - state.__nmCheckAt > 60 * 60_000) {
      state.__nmCheckAt = Date.now();
      await requestCheck().catch(() => {});
    }
    return "Waiting for the host updater's first check";
  }

  const latest = status.latest;
  const newer = latest && compareVersions(latest, APP_VERSION) > 0;
  if (installing) return `Installing ${installing.to}…`;
  if (!newer) return `Up to date (${APP_VERSION})`;

  const due = config.updates.auto && new Date().getHours() === config.updates.hour;
  // At most one automatic request per 2 hours, so a failed install isn't retried in a loop.
  if (due && (!state.__nmAutoUpdateAt || Date.now() - state.__nmAutoUpdateAt > 2 * 60 * 60_000)) {
    if (result && !result.ok && result.to === latest) return `${latest} is available, but installing it failed. Install it from Settings → Updates to try again.`;
    state.__nmAutoUpdateAt = Date.now();
    await requestInstall(latest, "automatic updates");
    return `Installing ${latest} (automatic updates)`;
  }
  return config.updates.auto ? `${latest} is available: installs at ${String(config.updates.hour).padStart(2, "0")}:00` : `${latest} is available`;
}
