/** GET /api/v1/uptime: the uptime report as JSON. Same query as the Reports page (period, target, kind, tag, subnet). */
import { apiReader, json } from "@/lib/api-guard";
import { deviceUptime, internetUptime, readReportParams, serviceUptime, trackingStart, type UptimeRow } from "@/lib/uptime";

export const dynamic = "force-dynamic";

const view = (r: UptimeRow, target: number) => ({
  id: r.id,
  name: r.name,
  detail: r.detail,
  type: r.type,
  tags: r.tags,
  availability: r.availability,
  meetsTarget: r.availability === null ? null : r.availability >= target,
  downtimeSec: r.downSec,
  outages: r.outages,
  longestOutageSec: r.longestSec,
  downNow: r.ongoing,
  countedSec: r.coveredSec,
});

export async function GET(req: Request) {
  const who = await apiReader(req);
  if (who instanceof Response) return who;
  const now = new Date();
  const p = readReportParams(Object.fromEntries(new URL(req.url).searchParams), now);
  const since = await trackingStart();
  const [d, s, i] = await Promise.all([deviceUptime(p.period, p.search, since, now), serviceUptime(p.period, p.search, p.filtered, since, now), p.filtered ? null : internetUptime(p.period, since, now)]);
  return json({
    period: { key: p.period.key, label: p.period.label, from: p.period.from, to: p.period.to },
    target: p.target,
    trackedSince: since,
    devices: d.map((r) => view(r, p.target)),
    services: s.map((r) => view(r, p.target)),
    internet: i?.map((r) => view(r, p.target)) ?? null,
  });
}
