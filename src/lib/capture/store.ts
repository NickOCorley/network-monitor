/**
 * The portal's side of the capture folder it shares with the capture container (server/capture.mjs):
 * control.json says what to record, status.json says how that's going, c<id>/ holds the files.
 */
import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { captures } from "@/db/schema";
import { isInternalIface } from "@/lib/capture-options";
import { config } from "@/lib/config";
import { renameRetry } from "@/lib/fs-retry";

export const CAPTURE_DIR = process.env.NM_CAPTURE_DIR || "/captures";
/** status.json is rewritten every 2 s; older than this, the agent isn't running. */
const STALE_MS = 20_000;
const FILE_RE = /^cap_\d+_(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.pcapng$/;

/** label: the adapter's name on Windows ("Ethernet"), where `name` is Npcap's \Device\NPF_{GUID}. */
export type AgentInterface = { name: string; label?: string; state: string | null; mac: string | null; speedMbps: number | null; virtual: boolean };
export type AgentCapture = { running: boolean; since: string | null; error: string | null; restarts: number; bytes: number };
export type AgentStatus = {
  at: string;
  agentStartedAt: string;
  interfaces: AgentInterface[];
  disk: { total: number; free: number } | null;
  usedBytes: number;
  captures: Record<string, AgentCapture>;
};

/** What the capture container last said, and whether it's still saying it. */
export async function readAgentStatus(): Promise<{ status: AgentStatus | null; live: boolean }> {
  try {
    const status = JSON.parse(await fs.readFile(path.join(/* turbopackIgnore: true */ CAPTURE_DIR, "status.json"), "utf8")) as AgentStatus;
    return { status, live: Date.now() - new Date(status.at).getTime() < STALE_MS };
  } catch {
    return { status: null, live: false };
  }
}

/** Tells the capture container what to record and how much to keep. Called on every change, and by the "capture" job. */
export async function writeControl(): Promise<void> {
  const rows = await db().select().from(captures).orderBy(asc(captures.id));
  const body = JSON.stringify(
    {
      writtenAt: new Date().toISOString(),
      keepDays: config.capture.keepDays,
      maxBytes: config.capture.maxBytes,
      minFreePct: 10,
      captures: rows.map((r) => ({ id: r.id, iface: r.iface, filter: r.filter, snaplen: r.snaplen, enabled: r.enabled })),
    },
    null,
    1,
  );
  await fs.mkdir(/* turbopackIgnore: true */ CAPTURE_DIR, { recursive: true });
  const tmp = path.join(/* turbopackIgnore: true */ CAPTURE_DIR, `.control.${process.pid}.tmp`);
  await fs.writeFile(/* turbopackIgnore: true */ tmp, body);
  await renameRetry(tmp, path.join(/* turbopackIgnore: true */ CAPTURE_DIR, "control.json"));
}

export type CaptureFile = {
  name: string;
  path: string;
  /** From the file name: when dumpcap opened it (UTC). */
  start: Date;
  /** The last write: when its last packet was saved. */
  end: Date;
  size: number;
};

/** A capture's files, oldest first. */
export async function captureFiles(id: number): Promise<CaptureFile[]> {
  const dir = path.join(/* turbopackIgnore: true */ CAPTURE_DIR, `c${id}`);
  let names: string[];
  try {
    names = await fs.readdir(/* turbopackIgnore: true */ dir);
  } catch {
    return [];
  }
  const out: CaptureFile[] = [];
  for (const name of names) {
    const m = FILE_RE.exec(name);
    if (!m) continue;
    try {
      const st = await fs.stat(path.join(/* turbopackIgnore: true */ dir, name));
      const [, y, mo, d, h, mi, s] = m.map(Number) as [number, number, number, number, number, number, number];
      out.push({ name, path: path.join(/* turbopackIgnore: true */ dir, name), start: new Date(Date.UTC(y, mo - 1, d, h, mi, s)), end: st.mtime, size: st.size });
    } catch {
      // Deleted by retention meanwhile.
    }
  }
  return out.sort((a, b) => a.start.getTime() - b.start.getTime() || a.name.localeCompare(b.name));
}

/** The files with packets in [from, to). */
export const filesInWindow = (files: CaptureFile[], from: Date, to: Date) => files.filter((f) => f.start.getTime() < to.getTime() && f.end.getTime() >= from.getTime());

/** A file of this capture by name (from a URL), or null: never a path outside its folder. */
export async function captureFile(id: number, name: string): Promise<CaptureFile | null> {
  if (!FILE_RE.test(name)) return null;
  return (await captureFiles(id)).find((f) => f.name === name) ?? null;
}

export type CaptureUsage = { files: number; bytes: number; oldest: Date | null; newest: Date | null; bytesPerDay: number | null };

/** How much a capture keeps, and how fast it's growing (from its last day of files; null until 15 minutes are in). */
export function usageOf(files: CaptureFile[], now = Date.now()): CaptureUsage {
  const bytes = files.reduce((n, f) => n + f.size, 0);
  const recent = files.filter((f) => f.start.getTime() >= now - 86_400_000);
  const span = recent.length ? Math.min(now, Math.max(...recent.map((f) => f.end.getTime()))) - recent[0]!.start.getTime() : 0;
  return {
    files: files.length,
    bytes,
    oldest: files[0]?.start ?? null,
    newest: files.length ? new Date(Math.max(...files.map((f) => f.end.getTime()))) : null,
    bytesPerDay: span >= 15 * 60_000 ? (recent.reduce((n, f) => n + f.size, 0) / span) * 86_400_000 : null,
  };
}

/** What all captures together may still use: the storage limit, or the disk short of 10% free, whichever is less. */
export function storageBudget(status: AgentStatus | null, maxBytes: number): number {
  if (!status?.disk) return maxBytes;
  return Math.max(0, Math.min(maxBytes, status.usedBytes + status.disk.free - status.disk.total * 0.1));
}

/** The interfaces to offer, the server's network ports first; the portal's internal network left out. */
export function interfaceOptions(status: AgentStatus | null): { value: string; label: string }[] {
  const list = (status?.interfaces ?? []).filter((i) => !isInternalIface(i.name));
  const describe = (i: AgentInterface) => {
    const parts = [i.state === "up" ? "up" : (i.state ?? "unknown")];
    if (i.speedMbps) parts.push(i.speedMbps >= 1000 ? `${i.speedMbps / 1000} Gbps` : `${i.speedMbps} Mbps`);
    return `${i.label || i.name} · ${parts.join(" · ")}${i.virtual && !/^(eth|ens|enp|eno)/.test(i.name) ? " (virtual)" : ""}`;
  };
  const rank = (i: AgentInterface) => (i.virtual && !/^(eth|ens|enp|eno)/.test(i.name) ? 1 : 0);
  return [...list].sort((a, b) => rank(a) - rank(b) || (a.state === "up" ? 0 : 1) - (b.state === "up" ? 0 : 1) || (a.label || a.name).localeCompare(b.label || b.name)).map((i) => ({ value: i.name, label: describe(i) }));
}
