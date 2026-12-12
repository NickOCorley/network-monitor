/** GET /api/v1/devices: every device that isn't hidden (merged addresses under their device), with status. ?tag= ?kind= ?subnet= ?status= filter like the Devices page; ?status=hidden lists the hidden ones. */
import { and, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { devices, subnets } from "@/db/schema";
import { apiReader, json } from "@/lib/api-guard";
import { deviceWhere, type DeviceSearch } from "@/lib/device-filters";
import { displayName } from "@/poller/inventory";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const who = await apiReader(req);
  if (who instanceof Response) return who;
  const q = new URL(req.url).searchParams;
  const search: DeviceSearch = {};
  for (const k of ["q", "status", "kind", "subnet", "source", "tag"] as const) {
    const v = q.get(k);
    if (v) search[k] = v;
  }
  const [rows, merged, subnetRows] = await Promise.all([
    db().select().from(devices).where(and(...deviceWhere(search))),
    db().select({ ip: devices.ip, of: devices.mergedIntoId }).from(devices).where(isNotNull(devices.mergedIntoId)),
    db().select({ id: subnets.id, cidr: subnets.cidr }).from(subnets),
  ]);
  const cidr = new Map(subnetRows.map((s) => [s.id, s.cidr]));
  const others = new Map<number, string[]>();
  for (const m of merged) others.set(m.of!, [...(others.get(m.of!) ?? []), m.ip]);
  return json({
    devices: rows.map((d) => ({
      id: d.id,
      name: displayName(d),
      ip: d.ip,
      otherIps: others.get(d.id) ?? [],
      mac: d.mac,
      hostname: d.hostname,
      kind: d.kind,
      vendor: d.vendor,
      os: d.os,
      tags: d.tags,
      subnet: d.subnetId ? (cidr.get(d.subnetId) ?? null) : null,
      monitored: d.monitored,
      /** null, or why it is hidden: "mac" (hidden by MAC address) or "kind" (its type isn't monitored). Hidden devices are only listed with ?status=hidden. */
      hidden: d.hidden,
      monitorOverride: d.monitorOverride,
      status: d.monitored ? d.status : "paused",
      statusChangedAt: d.statusChangedAt,
      latencyMs: d.latencyMs,
      lastSeenAt: d.lastSeenAt,
      firstSeenAt: d.firstSeenAt,
      uplinkDeviceId: d.uplinkDeviceId,
      uplinkPort: d.uplinkPort,
      sources: d.sources,
      notes: d.notes,
    })),
  });
}
