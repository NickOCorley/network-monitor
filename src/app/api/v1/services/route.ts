/** GET /api/v1/services: service checks with their status and uptime over the last day and week. */
import { apiReader, json } from "@/lib/api-guard";
import { loadServiceRows } from "@/app/(app)/services/service-table";
import { displayName } from "@/poller/inventory";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const who = await apiReader(req);
  if (who instanceof Response) return who;
  const rows = await loadServiceRows();
  return json({
    services: rows.map(({ c, d, uptime24, uptime7d }) => ({
      id: c.id,
      name: c.name,
      kind: c.kind,
      target: c.target,
      port: c.port,
      device: d ? { id: d.id, name: displayName(d), ip: d.ip } : null,
      enabled: c.enabled,
      status: c.enabled ? c.status : "paused",
      statusChangedAt: c.statusChangedAt,
      lastCheckedAt: c.lastCheckedAt,
      latencyMs: c.lastLatencyMs,
      lastError: c.lastError,
      uptime24h: uptime24,
      uptime7d,
    })),
  });
}
