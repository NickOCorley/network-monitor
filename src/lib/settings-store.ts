/**
 * Portal-edited settings: an in-memory copy of the settings table, shared by the portal and the
 * poller (same Node process), refreshed from the database at most every few seconds.
 * Secrets are encrypted with AES-256-GCM under a key derived from the session secret.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import { secret as readSecret } from "./secrets";
import { FIELD_BY_KEY, SECRET_KEYS } from "./settings-fields";

type Store = { values: Map<string, string>; unreadable: Set<string>; loadedAt: number };
const g = globalThis as unknown as { __nmSettings?: Store };

const REFRESH_MS = 5_000;

function key(): Buffer {
  const secret = readSecret("SESSION_SECRET");
  if (!secret || secret.length < 32) throw new Error("The session secret must be set (32+ characters) to store passwords and keys");
  return createHash("sha256").update(`network-monitor/settings/v1:${secret}`).digest();
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `enc:v1:${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${data.toString("base64")}`;
}

export function decrypt(stored: string): string {
  const [, , iv, tag, data] = stored.split(":");
  if (!stored.startsWith("enc:v1:") || !iv || !tag || data === undefined) throw new Error("not encrypted");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

/** Reads the settings table into memory (skipped if it was read in the last few seconds). */
export async function loadSettings(force = false): Promise<void> {
  if (!force && g.__nmSettings && Date.now() - g.__nmSettings.loadedAt < REFRESH_MS) return;
  if (!process.env.DATABASE_URL) return;
  try {
    const rows = await db().select().from(settings);
    const values = new Map<string, string>();
    const unreadable = new Set<string>();
    for (const r of rows) {
      if (SECRET_KEYS.has(r.key)) {
        try {
          values.set(r.key, decrypt(r.value));
        } catch {
          unreadable.add(r.key); // the session secret changed since it was saved: needs re-entering
        }
      } else values.set(r.key, r.value);
    }
    g.__nmSettings = { values, unreadable, loadedAt: Date.now() };
    applyTimeZone(values.get("TIME_ZONE"));
  } catch (err) {
    // Table not migrated yet, or the database is down: keep whatever we had.
    if (!g.__nmSettings) console.warn("[settings] could not load:", (err as Error).message);
  }
}

const tz = globalThis as unknown as { __nmServerTz?: string };

/** The server's own time zone (the container's TZ, which the installer takes from the server). */
export function serverTimeZone(): string {
  tz.__nmServerTz ??= process.env.TZ?.trim() || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return tz.__nmServerTz;
}

/**
 * Times shown in the portal, and the hour for automatic updates, use the time zone chosen on the
 * Settings page, or the server's. Node picks up a change to process.env.TZ straight away.
 */
function applyTimeZone(chosen: string | undefined) {
  const want = chosen?.trim() || serverTimeZone();
  if (process.env.TZ !== want) process.env.TZ = want;
}

/** The portal's value for a setting, or undefined when the portal hasn't set it. */
export function portalValue(name: string): string | undefined {
  return g.__nmSettings?.values.get(name);
}

export function settingSource(name: string): "portal" | "env" | "default" {
  if (g.__nmSettings?.values.has(name)) return "portal";
  if (process.env[name]?.trim()) return "env";
  return "default";
}

export function isUnreadable(name: string): boolean {
  return g.__nmSettings?.unreadable.has(name) ?? false;
}

/** Upserts the given settings (secrets encrypted). `null` deletes the row, falling back to .env / default. */
export async function saveSettings(values: Record<string, string | null>): Promise<void> {
  const upserts = Object.entries(values).filter((e): e is [string, string] => e[1] !== null && FIELD_BY_KEY.has(e[0]));
  const deletes = Object.entries(values)
    .filter(([, v]) => v === null)
    .map(([k]) => k);
  if (upserts.length) {
    await db()
      .insert(settings)
      .values(upserts.map(([k, v]) => ({ key: k, value: SECRET_KEYS.has(k) ? encrypt(v) : v })))
      .onConflictDoUpdate({ target: settings.key, set: { value: sql`excluded.value`, updatedAt: sql`now()` } });
  }
  if (deletes.length) await db().delete(settings).where(inArray(settings.key, deletes));
  await loadSettings(true);
}
