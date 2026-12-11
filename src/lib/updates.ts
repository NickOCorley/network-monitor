import "server-only";

/**
 * The app's side of automatic updates. Installing a new version means pulling a new image and
 * restarting the containers, which only the server can do, so it's done by the host updater
 * (deploy/network-monitor, run by systemd as root). The two talk through a shared folder:
 *
 *   state/status.json          written by the host: installed and newest published versions
 *   state/last-result.json     written by the host: how the last install went
 *   state/results.jsonl        written by the host: the last 50 results, one JSON object per line
 *   state/installing.json      written by the host while an install runs
 *   state/requests/*.json      written by the app: { action: "check" } or { action: "install", version }
 *   state/app/setup-code       written by the app until the admin account exists
 *
 * The container can only write to requests/ and app/ (they're owned by its user; the rest is root's).
 * The host only installs published versions of its own image that are newer than the current one,
 * so the app can't make it run anything else.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/** Set by deploy/compose.yaml; unset in development, where updates are off. */
export const STATE_DIR = process.env.NM_STATE_DIR || "";

export type UpdateStatus = {
  current: string;
  latest: string | null;
  checkedAt: string | null;
  image: string;
  updater: string;
  error?: string | null;
};

export type UpdateResult = { ok: boolean; from: string; to: string; at: string; message: string; backup?: string | null };
export type Installing = { to: string; from: string; startedAt: string };

async function readJson<T>(name: string): Promise<T | null> {
  if (!STATE_DIR) return null;
  try {
    return JSON.parse(await readFile(path.join(STATE_DIR, name), "utf8")) as T;
  } catch {
    return null;
  }
}

export const readStatus = () => readJson<UpdateStatus>("status.json");
export const readResult = () => readJson<UpdateResult>("last-result.json");
export const readInstalling = () => readJson<Installing>("installing.json");

/** Install results, oldest first. */
export async function readResults(): Promise<UpdateResult[]> {
  if (!STATE_DIR) return [];
  try {
    const text = await readFile(path.join(STATE_DIR, "results.jsonl"), "utf8");
    return text
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as UpdateResult];
        } catch {
          return [];
        }
      });
  } catch {
    return [];
  }
}

/** Whether the host updater is installed (it writes status.json on its first check). */
export async function updaterInstalled(): Promise<boolean> {
  return (await readStatus()) !== null;
}

async function request(body: Record<string, string>): Promise<void> {
  if (!STATE_DIR) throw new Error("Updates are handled by the host updater, which isn't installed here.");
  const dir = path.join(STATE_DIR, "requests");
  await mkdir(dir, { recursive: true });
  const name = `${Date.now()}-${randomBytes(4).toString("hex")}.json`;
  // One small write; the host waits a moment before reading a file this new.
  await writeFile(path.join(dir, name), JSON.stringify({ ...body, at: new Date().toISOString() }), { flag: "wx" });
}

export const requestCheck = () => request({ action: "check" });

export function requestInstall(version: string, by: string) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Not a version number");
  return request({ action: "install", version, by });
}
