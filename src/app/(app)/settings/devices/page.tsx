import type { Metadata } from "next";
import Link from "next/link";
import { and, asc, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { DEVICE_KINDS, devices, hiddenMacs, type DeviceKind } from "@/db/schema";
import { Empty, Panel, StatusPill, TableWrap, mono, td, th } from "@/components/bits";
import { KindLabel } from "@/components/device-icon";
import { HoverRow, RowLink } from "@/components/interactive";
import { MonitorOverride, UnhideMac } from "@/components/monitoring-buttons";
import { config } from "@/lib/config";
import { timeAgo } from "@/lib/format";
import { SECTIONS } from "@/lib/settings-fields";
import { displayName } from "@/poller/inventory";
import { color, s, space } from "@/ui/theme";
import { DeviceTypeForm } from "./device-type-form";

export const metadata: Metadata = { title: "Monitored devices · Settings" };

export default async function MonitoredDevicesPage() {
  const now = Date.now();
  const skip = config.skipKinds;
  const [kindRows, hidden, exceptions] = await Promise.all([
    db()
      .select({ kind: devices.kind, n: sql<number>`count(*)::int` })
      .from(devices)
      .where(isNull(devices.mergedIntoId))
      .groupBy(devices.kind),
    // Each hidden MAC with the device that has it now (if any).
    db()
      .select({ h: hiddenMacs, id: devices.id, ip: devices.ip, name: devices.name, hostname: devices.hostname, sysName: devices.sysName, kind: devices.kind })
      .from(hiddenMacs)
      .leftJoin(devices, and(eq(devices.mac, hiddenMacs.mac), isNull(devices.mergedIntoId)))
      .orderBy(desc(hiddenMacs.hiddenAt)),
    db()
      .select()
      .from(devices)
      .where(and(isNotNull(devices.monitorOverride), isNull(devices.mergedIntoId)))
      .orderBy(desc(devices.monitorOverride), asc(devices.ip)),
  ]);
  const counts = Object.fromEntries(kindRows.map((r) => [r.kind, r.n])) as Partial<Record<DeviceKind, number>>;
  const hiddenByKind = kindRows.filter((r) => skip.includes(r.kind)).reduce((a, r) => a + r.n, 0);
  // One row per MAC: the same MAC at two addresses lists both.
  const macs = [...new Set(hidden.map((r) => r.h.mac))];

  return (
    <>
      <Panel title={SECTIONS.devices.title}>
        <div style={s.stack(space.md)}>
          <p style={s.small}>{SECTIONS.devices.intro}</p>
          <DeviceTypeForm monitored={DEVICE_KINDS.filter((k) => !skip.includes(k))} counts={counts} />
          {skip.length && hiddenByKind ? (
            <p style={{ ...s.small, fontSize: "0.85rem" }}>
              <Link href="/devices?status=hidden-kind" style={{ color: color.link, fontWeight: 600 }}>
                See the {hiddenByKind} device{hiddenByKind === 1 ? "" : "s"} hidden by type
              </Link>
              , and open one to monitor it anyway.
            </p>
          ) : null}
        </div>
      </Panel>

      <Panel title={`Hidden by MAC address${macs.length ? ` (${macs.length})` : ""}`} pad={false}>
        {!hidden.length ? (
          <Empty title="No devices are hidden">Use Hide on a device&apos;s page to stop monitoring it and leave it out of the lists, whatever address it turns up at.</Empty>
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <th style={th}>Device</th>
                <th style={th}>MAC address</th>
                <th style={th}>Hidden</th>
                <th style={th}>
                  <span style={s.srOnly}>Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {hidden.map((r) => (
                <HoverRow key={`${r.h.mac}-${r.id ?? "none"}`}>
                  <td style={{ ...td, minWidth: 200 }}>
                    {r.id ? (
                      <>
                        <RowLink href={`/devices/${r.id}`}>{displayName({ name: r.name, hostname: r.hostname, sysName: r.sysName, ip: r.ip! })}</RowLink>
                        <div style={{ ...s.small, fontSize: "0.8rem" }}>
                          <span style={mono}>{r.ip}</span>
                        </div>
                      </>
                    ) : (
                      <>
                        <strong style={{ color: color.ink }}>{r.h.label || "Unnamed"}</strong>
                        <div style={{ ...s.small, fontSize: "0.8rem" }}>Not on the network now. Stays hidden if it comes back.</div>
                      </>
                    )}
                  </td>
                  <td style={{ ...td, ...mono }}>{r.h.mac}</td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>
                    {timeAgo(r.h.hiddenAt, now)}
                    {r.h.hiddenBy ? <div style={{ ...s.small, fontSize: "0.8rem" }}>by {r.h.hiddenBy}</div> : null}
                  </td>
                  <td style={{ ...td, textAlign: "right" }}>
                    <UnhideMac mac={r.h.mac} compact />
                  </td>
                </HoverRow>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Panel>

      <Panel title={`Set on the device${exceptions.length ? ` (${exceptions.length})` : ""}`} pad={false}>
        {!exceptions.length ? (
          <Empty title="Every device follows the type rule">Set Monitoring to Always or Never in a device&apos;s settings to make an exception for it.</Empty>
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <th style={th}>Device</th>
                <th style={th}>Type</th>
                <th style={th}>Setting</th>
                <th style={th}>
                  <span style={s.srOnly}>Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {exceptions.map((d) => {
                const ruleSays = !skip.includes(d.kind);
                return (
                  <HoverRow key={d.id}>
                    <td style={{ ...td, minWidth: 200 }}>
                      <RowLink href={`/devices/${d.id}`}>{displayName(d)}</RowLink>
                      <div style={{ ...s.small, fontSize: "0.8rem" }}>
                        <span style={mono}>{d.ip}</span>
                      </div>
                    </td>
                    <td style={{ ...td, minWidth: 160 }}>
                      <KindLabel kind={d.kind} sub={ruleSays ? "Type monitored" : "Type not monitored"} />
                    </td>
                    <td style={td}>
                      <div style={s.row(space.xs)}>
                        <StatusPill status={d.status} paused={!d.monitored} hidden={Boolean(d.hidden)} />
                        <span style={{ fontSize: "0.88rem" }}>{d.monitorOverride ? "Always monitor" : "Never monitor"}</span>
                      </div>
                      {d.monitorOverride === ruleSays ? <div style={{ ...s.small, fontSize: "0.8rem", marginTop: 2 }}>Same as the type rule</div> : null}
                    </td>
                    <td style={{ ...td, textAlign: "right" }}>
                      <MonitorOverride id={d.id} value={null} label="Follow the type rule" compact variant="ghost" />
                    </td>
                  </HoverRow>
                );
              })}
            </tbody>
          </TableWrap>
        )}
      </Panel>
    </>
  );
}
