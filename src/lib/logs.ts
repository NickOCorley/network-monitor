/** Reading stored syslog messages and traps. Server only. */
import "server-only";
import { and, desc, eq, ilike, lt, lte, or, type SQL } from "drizzle-orm";
import { headers } from "next/headers";
import { db } from "@/db";
import { devices, jobs, logMessages } from "@/db/schema";
import type { LogRow } from "@/components/log-table";
import { displayName } from "@/poller/inventory";

export type LogFilter = { device?: number; source?: string; level?: number; kind?: "syslog" | "trap"; q?: string; before?: number };

export async function loadLogs(f: LogFilter, limit = 200): Promise<LogRow[]> {
  const where: SQL[] = [];
  if (f.device !== undefined) where.push(eq(logMessages.deviceId, f.device));
  if (f.source) where.push(eq(logMessages.source, f.source));
  if (f.level !== undefined) where.push(lte(logMessages.severity, f.level));
  if (f.kind) where.push(eq(logMessages.kind, f.kind));
  if (f.before) where.push(lt(logMessages.id, f.before));
  if (f.q) {
    const like = `%${f.q}%`;
    where.push(or(ilike(logMessages.message, like), ilike(logMessages.app, like), ilike(logMessages.host, like), ilike(logMessages.source, like))!);
  }
  const rows = await db()
    .select({ l: logMessages, d: { id: devices.id, name: devices.name, hostname: devices.hostname, sysName: devices.sysName, ip: devices.ip } })
    .from(logMessages)
    .leftJoin(devices, eq(devices.id, logMessages.deviceId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(logMessages.id))
    .limit(limit);
  return rows.map(({ l, d }) => ({ ...l, deviceName: d?.id ? displayName(d) : null }));
}

/** The receiver's last report: listening, off, or why it can't listen. */
export async function receiverStatus(): Promise<{ ok: boolean; message: string } | null> {
  const [row] = await db().select({ ok: jobs.ok, message: jobs.message }).from(jobs).where(eq(jobs.name, "logs"));
  return row ? { ok: Boolean(row.ok), message: row.message ?? "" } : null;
}

/** This server's address as the browser reached it, for "send syslog here". */
export async function serverAddress(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  return host.replace(/:\d+$/, "").replace(/^\[|\]$/g, "") || "<this server>";
}
