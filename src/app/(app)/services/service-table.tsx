/**
 * Service checks as a table, for the Services page and a device's page. Server component: the
 * buttons are the client ServiceActions.
 */
import { and, asc, eq, gt, sql } from "drizzle-orm";
import Link from "next/link";
import { db } from "@/db";
import { devices, serviceChecks, serviceSamples, type Device, type ServiceCheck } from "@/db/schema";
import { mono, rowLink, TableWrap, td, th, StatusPill } from "@/components/bits";
import { HoverRow } from "@/components/interactive";
import { duration, ms, timeAgo } from "@/lib/format";
import { SERVICE_KIND_LABEL, serviceTarget } from "@/lib/service-options";
import { displayName } from "@/poller/inventory";
import { color, s } from "@/ui/theme";
import { ServiceActions, type ServiceView } from "./service-forms";

export type ServiceRow = { c: ServiceCheck; d: Device | null; uptime24: number | null; uptime7d: number | null };

/** Checks with their device and uptime over the last day and week, problems first. */
export async function loadServiceRows(deviceId?: number): Promise<ServiceRow[]> {
  const rows = await db()
    .select({ c: serviceChecks, d: devices })
    .from(serviceChecks)
    .leftJoin(devices, eq(devices.id, serviceChecks.deviceId))
    .where(deviceId ? eq(serviceChecks.deviceId, deviceId) : undefined)
    .orderBy(asc(serviceChecks.name));
  if (!rows.length) return [];
  const up = await db()
    .select({
      checkId: serviceSamples.checkId,
      day: sql<number | null>`avg(case when ${serviceSamples.at} > now() - interval '1 day' then ${serviceSamples.ok}::int end)::float`,
      week: sql<number | null>`avg(${serviceSamples.ok}::int)::float`,
    })
    .from(serviceSamples)
    .where(and(gt(serviceSamples.at, sql`now() - interval '7 days'`), deviceId ? sql`${serviceSamples.checkId} in (select id from service_checks where device_id = ${deviceId})` : undefined))
    .groupBy(serviceSamples.checkId);
  const byId = new Map(up.map((u) => [u.checkId, u]));
  const rank = (r: { c: ServiceCheck }) => (!r.c.enabled ? 3 : r.c.status === "down" ? 0 : r.c.failures > 0 ? 1 : 2);
  return rows
    .map(({ c, d }) => ({ c, d, uptime24: byId.get(c.id)?.day ?? null, uptime7d: byId.get(c.id)?.week ?? null }))
    .sort((a, b) => rank(a) - rank(b));
}

export const toView = (c: ServiceCheck): ServiceView => ({
  id: c.id,
  deviceId: c.deviceId,
  name: c.name,
  kind: c.kind,
  target: c.target,
  port: c.port,
  query: c.query,
  expect: c.expect,
  statuses: c.statuses,
  verifyTls: c.verifyTls,
  intervalSec: c.intervalSec,
  enabled: c.enabled,
});

const pct = (v: number | null) => (v === null ? "—" : v >= 0.9995 ? "100%" : `${(Math.floor(v * 1000) / 10).toFixed(1)}%`);
const pctColor = (v: number | null) => (v === null ? undefined : v < 0.99 ? color.bad : v < 0.999 ? color.warn : undefined);

export function ServiceTable({ rows, showDevice, devices: deviceOptions }: { rows: ServiceRow[]; showDevice: boolean; devices?: { value: string; label: string }[] }) {
  const now = Date.now();
  return (
    <TableWrap>
      <thead>
        <tr>
          <th style={th}>Service</th>
          {showDevice ? <th style={th}>Device</th> : null}
          <th style={th}>Status</th>
          <th style={{ ...th, textAlign: "right" }}>Response</th>
          <th style={{ ...th, textAlign: "right" }}>Up 24 h</th>
          <th style={{ ...th, textAlign: "right" }}>Up 7 d</th>
          <th style={th}>
            <span style={s.srOnly}>Actions</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ c, d, uptime24, uptime7d }) => (
          <HoverRow key={c.id}>
            <td style={{ ...td, minWidth: 220 }} id={`check-${c.id}`}>
              <strong style={{ color: color.ink }}>{c.name}</strong>
              <div style={{ ...s.small, fontSize: "0.8rem", overflowWrap: "anywhere" }}>
                <span style={{ fontWeight: 650 }}>{SERVICE_KIND_LABEL[c.kind]}</span> · <span style={{ ...mono, fontSize: "0.78rem", whiteSpace: "normal" }}>{serviceTarget(c, d?.ip)}</span>
              </div>
            </td>
            {showDevice ? (
              <td style={td}>
                {d ? (
                  <Link href={`/devices/${d.id}#services`} style={rowLink}>
                    {displayName(d)}
                  </Link>
                ) : (
                  <span style={s.small}>—</span>
                )}
              </td>
            ) : null}
            <td style={{ ...td, minWidth: 200 }}>
              <StatusPill status={c.status} paused={!c.enabled} />
              {c.enabled && c.lastError ? (
                <div style={{ fontSize: "0.82rem", marginTop: 4, color: c.status === "down" ? color.bad : color.warn, overflowWrap: "anywhere" }}>
                  {c.lastError}
                  {c.status !== "down" && c.failures ? " (once; down if it fails again)" : ""}
                </div>
              ) : null}
              {c.enabled ? (
                <div style={{ ...s.small, fontSize: "0.78rem", marginTop: 2 }}>
                  {c.lastCheckedAt ? `${c.lastDetail ? `${c.lastDetail} · ` : ""}checked ${timeAgo(c.lastCheckedAt, now)}` : "Not checked yet"}
                  {c.status !== "unknown" && c.statusChangedAt ? ` · ${c.status} for ${duration(Math.max(60, Math.round((now - c.statusChangedAt.getTime()) / 1000)))}` : ""}
                </div>
              ) : null}
            </td>
            <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{c.enabled && c.lastLatencyMs !== null ? ms(c.lastLatencyMs) : "—"}</td>
            <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", color: pctColor(uptime24) }}>{pct(uptime24)}</td>
            <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", color: pctColor(uptime7d) }}>{pct(uptime7d)}</td>
            <td style={{ ...td, textAlign: "right" }}>
              <ServiceActions check={toView(c)} devices={deviceOptions} />
            </td>
          </HoverRow>
        ))}
      </tbody>
    </TableWrap>
  );
}
