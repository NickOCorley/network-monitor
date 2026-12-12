/**
 * GET /api/v1/events: the event log. ?after=<id> returns newer events, oldest first, for polling
 * (keep the last id you saw); without it, the newest first. ?type= ?severity= ?device= filter; ?limit= up to 1000.
 */
import { and, asc, desc, eq, gt, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { events } from "@/db/schema";
import { apiReader, json } from "@/lib/api-guard";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const who = await apiReader(req);
  if (who instanceof Response) return who;
  const q = new URL(req.url).searchParams;
  const limit = Math.min(1000, Math.max(1, Number(q.get("limit")) || 100));
  const after = Number(q.get("after"));
  const where: SQL[] = [];
  if (Number.isInteger(after) && q.get("after")) where.push(gt(events.id, after));
  const type = q.get("type");
  if (type) where.push(eq(events.type, type as (typeof events.$inferSelect)["type"]));
  const severity = q.get("severity");
  if (severity) where.push(eq(events.severity, severity as (typeof events.$inferSelect)["severity"]));
  const device = Number(q.get("device"));
  if (q.get("device") && Number.isInteger(device)) where.push(eq(events.deviceId, device));
  const rows = await db()
    .select({ id: events.id, at: events.at, deviceId: events.deviceId, label: events.label, type: events.type, severity: events.severity, message: events.message, detail: events.detail, href: events.href })
    .from(events)
    .where(where.length ? and(...where) : undefined)
    .orderBy(q.get("after") ? asc(events.id) : desc(events.id))
    .limit(limit);
  return json({ events: rows });
}
