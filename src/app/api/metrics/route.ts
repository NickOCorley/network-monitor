/**
 * Prometheus metrics: devices, service checks, certificates, interfaces, health readings, the
 * internet connection and background jobs, as they are now. Needs an API token (Settings → API and
 * metrics), or a signed-in browser.
 */
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { certificates, deviceMetrics, devices, interfaces, internetOutages, ipConflicts, jobs, serviceChecks, subnets } from "@/db/schema";
import { apiReader } from "@/lib/api-guard";
import { render, type Family } from "@/lib/prometheus";
import { APP_VERSION } from "@/lib/version";
import { displayName } from "@/poller/inventory";

export const dynamic = "force-dynamic";

const STATUS_NUM = { ok: 0, warn: 1, bad: 2, unknown: -1 } as const;
const secs = (d: Date | null | undefined) => (d ? d.getTime() / 1000 : null);

export async function GET(req: Request) {
  const who = await apiReader(req);
  if (who instanceof Response) return who;

  const [devs, subnetRows, checks, certs, ports, readings, inet, [conflicts], jobRows] = await Promise.all([
    db().select().from(devices).where(isNull(devices.mergedIntoId)),
    db().select({ id: subnets.id, cidr: subnets.cidr }).from(subnets),
    db().select({ c: serviceChecks, d: { name: devices.name, hostname: devices.hostname, sysName: devices.sysName, ip: devices.ip } }).from(serviceChecks).leftJoin(devices, eq(devices.id, serviceChecks.deviceId)),
    db().select().from(certificates),
    db()
      .select({ i: interfaces, d: { name: devices.name, hostname: devices.hostname, sysName: devices.sysName, ip: devices.ip } })
      .from(interfaces)
      .innerJoin(devices, eq(devices.id, interfaces.deviceId))
      .where(and(isNull(devices.mergedIntoId), isNotNull(interfaces.operUp))),
    db()
      .select({ m: deviceMetrics, d: { name: devices.name, hostname: devices.hostname, sysName: devices.sysName, ip: devices.ip } })
      .from(deviceMetrics)
      .innerJoin(devices, eq(devices.id, deviceMetrics.deviceId)),
    db().select({ kind: internetOutages.kind }).from(internetOutages).where(isNull(internetOutages.endedAt)),
    db().select({ n: sql<number>`count(*)::int` }).from(ipConflicts).where(isNull(ipConflicts.resolvedAt)),
    db().select().from(jobs),
  ]);
  const cidr = new Map(subnetRows.map((s) => [s.id, s.cidr]));
  const monitored = devs.filter((d) => d.monitored);
  const devLabels = (d: (typeof devs)[number]) => ({ id: d.id, name: displayName(d), ip: d.ip, kind: d.kind, subnet: d.subnetId ? cidr.get(d.subnetId) : undefined });
  const count = (pred: (d: (typeof devs)[number]) => boolean) => devs.filter(pred).length;

  const families: Family[] = [
    { name: "netmon_build_info", help: "The monitor's version.", type: "gauge", samples: [{ labels: { version: APP_VERSION }, value: 1 }] },
    {
      name: "netmon_devices",
      help: "Devices by status (merged addresses counted once).",
      type: "gauge",
      samples: [
        { labels: { status: "up" }, value: count((d) => d.monitored && d.status === "up") },
        { labels: { status: "down" }, value: count((d) => d.monitored && d.status === "down") },
        { labels: { status: "unknown" }, value: count((d) => d.monitored && d.status === "unknown") },
        { labels: { status: "paused" }, value: count((d) => !d.monitored) },
      ],
    },
    { name: "netmon_device_up", help: "1 when a monitored device answers, 0 when it's down. Devices not checked yet are left out.", type: "gauge", samples: monitored.filter((d) => d.status !== "unknown").map((d) => ({ labels: devLabels(d), value: d.status === "up" ? 1 : 0 })) },
    { name: "netmon_device_latency_seconds", help: "Response time of the last check.", type: "gauge", samples: monitored.filter((d) => d.status === "up").map((d) => ({ labels: devLabels(d), value: d.latencyMs === null ? null : d.latencyMs / 1000 })) },
    { name: "netmon_device_status_changed_timestamp_seconds", help: "When the device last went up or down.", type: "gauge", samples: monitored.map((d) => ({ labels: devLabels(d), value: secs(d.statusChangedAt) })) },
    { name: "netmon_device_uptime_seconds", help: "The device's own uptime, from SNMP.", type: "gauge", samples: devs.map((d) => ({ labels: devLabels(d), value: d.uptimeSec })) },
    {
      name: "netmon_service_up",
      help: "1 when a service check passes, 0 when it's down. Paused and not yet run checks are left out.",
      type: "gauge",
      samples: checks.filter(({ c }) => c.enabled && c.status !== "unknown").map(({ c, d }) => ({ labels: { id: c.id, name: c.name, kind: c.kind, device: d?.ip ? displayName(d) : undefined }, value: c.status === "up" ? 1 : 0 })),
    },
    {
      name: "netmon_service_latency_seconds",
      help: "How long the last run of the check took.",
      type: "gauge",
      samples: checks.filter(({ c }) => c.enabled).map(({ c, d }) => ({ labels: { id: c.id, name: c.name, kind: c.kind, device: d?.ip ? displayName(d) : undefined }, value: c.lastLatencyMs === null ? null : c.lastLatencyMs / 1000 })),
    },
    {
      name: "netmon_certificate_not_after_timestamp_seconds",
      help: "When each TLS certificate the monitor has seen expires.",
      type: "gauge",
      samples: certs.map((c) => ({ labels: { host: c.host, port: c.port, subject: c.subject, self_signed: c.selfSigned ? "true" : "false" }, value: secs(c.validTo) })),
    },
    { name: "netmon_interface_oper_up", help: "1 when the port's link is up.", type: "gauge", samples: ports.map(({ i, d }) => ({ labels: { device: displayName(d), ip: d.ip, interface: i.name || i.descr, alias: i.alias }, value: i.operUp ? 1 : 0 })) },
    {
      name: "netmon_interface_receive_bits_per_second",
      help: "Traffic in, averaged over the last SNMP poll.",
      type: "gauge",
      samples: ports.map(({ i, d }) => ({ labels: { device: displayName(d), ip: d.ip, interface: i.name || i.descr }, value: i.inBps })),
    },
    {
      name: "netmon_interface_transmit_bits_per_second",
      help: "Traffic out, averaged over the last SNMP poll.",
      type: "gauge",
      samples: ports.map(({ i, d }) => ({ labels: { device: displayName(d), ip: d.ip, interface: i.name || i.descr }, value: i.outBps })),
    },
    { name: "netmon_interface_speed_bits_per_second", help: "Link speed.", type: "gauge", samples: ports.map(({ i, d }) => ({ labels: { device: displayName(d), ip: d.ip, interface: i.name || i.descr }, value: i.speedMbps === null ? null : i.speedMbps * 1e6 })) },
    {
      name: "netmon_health_value",
      help: "Health readings (CPU and memory %, temperatures in C, fan rpm, UPS runtime in minutes…).",
      type: "gauge",
      samples: readings.map(({ m, d }) => ({ labels: { device: displayName(d), ip: d.ip, group: m.group, key: m.key, label: m.label, unit: m.unit }, value: m.value })),
    },
    {
      name: "netmon_health_status",
      help: "Health reading state: 0 ok, 1 warning, 2 bad, -1 unknown.",
      type: "gauge",
      samples: readings.map(({ m, d }) => ({ labels: { device: displayName(d), ip: d.ip, group: m.group, key: m.key, label: m.label }, value: STATUS_NUM[m.status] })),
    },
    {
      name: "netmon_internet_outage",
      help: "1 while there's an outage of this kind: internet (the ISP), local (the monitor's own network) or dns.",
      type: "gauge",
      samples: (["internet", "local", "dns"] as const).map((k) => ({ labels: { kind: k }, value: inet.some((o) => o.kind === k) ? 1 : 0 })),
    },
    { name: "netmon_ip_conflicts", help: "Open IP address conflicts.", type: "gauge", samples: [{ value: conflicts?.n ?? 0 }] },
    { name: "netmon_job_success", help: "1 when the background job's last run worked.", type: "gauge", samples: jobRows.filter((j) => j.ok !== null).map((j) => ({ labels: { job: j.name }, value: j.ok ? 1 : 0 })) },
    { name: "netmon_job_last_run_timestamp_seconds", help: "When the background job last finished.", type: "gauge", samples: jobRows.map((j) => ({ labels: { job: j.name }, value: secs(j.finishedAt) })) },
  ];
  return new Response(render(families), { headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" } });
}
