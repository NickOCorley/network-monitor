/** Uptime report data: devices, service checks and the internet connection over a period. Server only. */
import "server-only";
import { and, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { devices, internetOutages, internetTargets, outages, serviceChecks } from "@/db/schema";
import { deviceWhere, FILTER_KEYS, type DeviceSearch } from "@/lib/device-filters";
import { kindLabels } from "@/lib/format";
import { SERVICE_KIND_LABEL } from "@/lib/service-options";
import { computeUptime, dayStarts, periodFor, SLA_TARGETS, type Interval, type Period, type Uptime } from "@/lib/uptime-calc";
import { displayName } from "@/poller/inventory";

export type UptimeRow = Uptime & { id: number; name: string; detail: string; href: string; type: string; tags: string[] };

export type ReportParams = { period: Period; search: DeviceSearch; target: number; targetKey: string; filtered: boolean };

/** Page and CSV read the same query string: period, target and the device list's filters. */
export function readReportParams(sp: Record<string, string | string[] | undefined>, now = new Date()): ReportParams {
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : undefined);
  const search: DeviceSearch = {};
  // Only the filters that make sense for a report (not free text search or "found by").
  for (const k of ["kind", "tag", "subnet"] as const) if (one(k)) search[k] = one(k);
  const targetKey = (SLA_TARGETS as readonly string[]).includes(one("target") ?? "") ? one("target")! : "99.9";
  return { period: periodFor(one("period"), now), search, target: Number(targetKey) / 100, targetKey, filtered: Object.keys(search).length > 0 };
}

/** Query string for the same report, e.g. for the CSV link. */
export function reportQuery(p: ReportParams): string {
  const q = new URLSearchParams({ period: p.period.key, target: p.targetKey });
  for (const k of FILTER_KEYS) if (p.search[k]) q.set(k, p.search[k]!);
  return q.toString();
}

/**
 * When outage records begin: the oldest outage, event or sample still kept. Before it, nothing is
 * known, so it isn't counted as uptime.
 */
export async function trackingStart(): Promise<Date> {
  const [row] = (await db().execute(sql`
    select least(
      (select min(started_at) from outages),
      (select min(started_at) from internet_outages),
      (select min(at) from events),
      (select min(at) from ping_samples)
    ) as at
  `)) as unknown as { at: Date | string | null }[];
  return row?.at ? new Date(row.at) : new Date();
}

const inPeriod = (p: Period) => and(lt(outages.startedAt, p.to), or(isNull(outages.endedAt), gt(outages.endedAt, p.from)));

function group<K>(rows: (Interval & { key: K })[]): Map<K, Interval[]> {
  const m = new Map<K, Interval[]>();
  for (const r of rows) m.set(r.key, [...(m.get(r.key) ?? []), { startedAt: r.startedAt, endedAt: r.endedAt }]);
  return m;
}

const worstFirst = (a: UptimeRow, b: UptimeRow) => (a.availability ?? 2) - (b.availability ?? 2) || b.downSec - a.downSec || a.name.localeCompare(b.name, undefined, { numeric: true });

/** Monitored devices matching the filters. */
export async function deviceUptime(p: Period, search: DeviceSearch, since: Date, now = new Date()): Promise<UptimeRow[]> {
  const list = await db()
    .select()
    .from(devices)
    .where(and(...deviceWhere(search), eq(devices.monitored, true)));
  if (!list.length) return [];
  const rows = await db()
    .select({ key: outages.deviceId, startedAt: outages.startedAt, endedAt: outages.endedAt })
    .from(outages)
    .where(and(isNotNull(outages.deviceId), inPeriod(p)));
  const byDevice = group(rows);
  const days = dayStarts(p.from, p.to);
  return list
    .map((d) => ({
      id: d.id,
      name: displayName(d),
      detail: d.ip,
      href: `/devices/${d.id}`,
      type: kindLabels[d.kind] ?? d.kind,
      tags: d.tags,
      ...computeUptime(byDevice.get(d.id) ?? [], p.from, p.to, new Date(Math.max(since.getTime(), d.firstSeenAt.getTime())), now, days),
    }))
    .sort(worstFirst);
}

/** Enabled service checks; with device filters, only checks on matching devices. */
export async function serviceUptime(p: Period, search: DeviceSearch, filtered: boolean, since: Date, now = new Date()): Promise<UptimeRow[]> {
  const list = await db().select({ c: serviceChecks, d: devices }).from(serviceChecks).leftJoin(devices, eq(devices.id, serviceChecks.deviceId)).where(eq(serviceChecks.enabled, true));
  let keep = list;
  if (filtered) {
    const ids = new Set((await db().select({ id: devices.id }).from(devices).where(and(...deviceWhere(search)))).map((r) => r.id));
    keep = list.filter(({ c }) => c.deviceId !== null && ids.has(c.deviceId));
  }
  if (!keep.length) return [];
  const rows = await db()
    .select({ key: outages.checkId, startedAt: outages.startedAt, endedAt: outages.endedAt })
    .from(outages)
    .where(and(inArray(outages.checkId, keep.map(({ c }) => c.id)), inPeriod(p)));
  const byCheck = group(rows);
  const days = dayStarts(p.from, p.to);
  return keep
    .map(({ c, d }) => ({
      id: c.id,
      name: c.name,
      detail: d ? `${SERVICE_KIND_LABEL[c.kind]} on ${displayName(d)}` : `${SERVICE_KIND_LABEL[c.kind]} · ${c.target}`,
      href: d ? `/devices/${d.id}#services` : "/services",
      type: SERVICE_KIND_LABEL[c.kind],
      tags: d?.tags ?? [],
      ...computeUptime(byCheck.get(c.id) ?? [], p.from, p.to, new Date(Math.max(since.getTime(), c.createdAt.getTime())), now, days),
    }))
    .sort(worstFirst);
}

/** The internet connection, when its monitoring is on: ISP outages, and local network and DNS problems. */
export async function internetUptime(p: Period, since: Date, now = new Date()): Promise<UptimeRow[] | null> {
  const [{ n } = { n: 0 }] = await db().select({ n: sql<number>`count(*)::int` }).from(internetTargets);
  if (!n) return null;
  const rows = await db()
    .select({ key: internetOutages.kind, startedAt: internetOutages.startedAt, endedAt: internetOutages.endedAt })
    .from(internetOutages)
    .where(and(lt(internetOutages.startedAt, p.to), or(isNull(internetOutages.endedAt), gt(internetOutages.endedAt, p.from))));
  const byKind = group(rows);
  const days = dayStarts(p.from, p.to);
  const kinds = [
    { key: "internet", name: "Internet connection", detail: "Outages at the ISP or the internet link" },
    { key: "local", name: "Local network", detail: "The monitor couldn't reach its own gateway" },
    { key: "dns", name: "DNS", detail: "Name lookups failing while the internet worked" },
  ] as const;
  return kinds.map((k, i) => ({ id: i, name: k.name, detail: k.detail, href: "/internet", type: "Internet", tags: [], ...computeUptime(byKind.get(k.key) ?? [], p.from, p.to, since, now, days) }));
}
