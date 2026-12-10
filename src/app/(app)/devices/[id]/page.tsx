import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { asc, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { devices, events, interfaces, snmpProfiles, subnets } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Facts, Page, PageHead, Panel, Sources, StatusPill, TableWrap, mono, td, th } from "@/components/bits";
import { KindLabel, KindTile } from "@/components/device-icon";
import { RowLink, HoverRow } from "@/components/interactive";
import { EventList } from "@/components/event-list";
import { TimeChart } from "@/components/time-chart";
import { requireUser } from "@/lib/auth";
import { bps, duration, kindLabels, ms, speed, timeAgo } from "@/lib/format";
import { ipSortKey } from "@/lib/net";
import { displayName } from "@/poller/inventory";
import { Badge } from "@/ui/components";
import { color, s, space } from "@/ui/theme";
import { DeleteDevice, EditDevice } from "./device-detail-forms";

type Params = { id: string };
type Search = { range?: string; if?: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const id = Number((await params).id);
  const d = Number.isInteger(id) ? (await db().select().from(devices).where(eq(devices.id, id)).limit(1))[0] : undefined;
  return { title: d ? displayName(d) : "Device" };
}

const RANGES = { "24h": { hours: 24, bucket: "5 minutes", label: "24 hours" }, "7d": { hours: 168, bucket: "1 hour", label: "7 days" } } as const;

export default async function DevicePage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<Search> }) {
  await requireUser();
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const sp = await searchParams;
  const rangeKey = sp.range === "7d" ? "7d" : "24h";
  const range = RANGES[rangeKey];
  const now = Date.now();

  const d = (await db().select().from(devices).where(eq(devices.id, id)).limit(1))[0];
  if (!d) notFound();

  const [subnet, uplink, profile, profiles, ifs, attached, log] = await Promise.all([
    d.subnetId ? db().select().from(subnets).where(eq(subnets.id, d.subnetId)).limit(1).then((r) => r[0]) : undefined,
    d.uplinkDeviceId ? db().select().from(devices).where(eq(devices.id, d.uplinkDeviceId)).limit(1).then((r) => r[0]) : undefined,
    d.snmpProfileId ? db().select().from(snmpProfiles).where(eq(snmpProfiles.id, d.snmpProfileId)).limit(1).then((r) => r[0]) : undefined,
    db().select({ id: snmpProfiles.id, name: snmpProfiles.name }).from(snmpProfiles).orderBy(asc(snmpProfiles.priority)),
    db().select().from(interfaces).where(eq(interfaces.deviceId, id)).orderBy(asc(interfaces.ifIndex)),
    db().select().from(devices).where(eq(devices.uplinkDeviceId, id)),
    db().select().from(events).where(eq(events.deviceId, id)).orderBy(desc(events.at)).limit(25),
  ]);
  attached.sort((a, b) => ipSortKey(a.ip) - ipSortKey(b.ip));

  // Latency + failures, bucketed.
  const since = sql`now() - make_interval(hours => ${range.hours})`;
  const latency = (await db().execute(sql`
    select extract(epoch from date_bin(${range.bucket}::interval, at, timestamptz '2000-01-01'))::bigint * 1000 as t,
           avg(latency_ms)::real as avg,
           count(*) filter (where latency_ms is null)::int as failed,
           count(*)::int as total
    from ping_samples where device_id = ${id} and at > ${since}
    group by 1 order by 1`)) as unknown as { t: string; avg: number | null; failed: number; total: number }[];
  const checks = latency.reduce((a, r) => a + r.total, 0);
  const failedChecks = latency.reduce((a, r) => a + r.failed, 0);
  const availability = checks ? ((checks - failedChecks) / checks) * 100 : null;

  // Traffic for the chosen interface (default: the busiest one that's up).
  const busiest = [...ifs].filter((i) => i.operUp).sort((a, b) => (b.inBps ?? 0) + (b.outBps ?? 0) - ((a.inBps ?? 0) + (a.outBps ?? 0)))[0];
  const chosenIf = ifs.find((i) => String(i.id) === sp.if) ?? busiest;
  const traffic = chosenIf
    ? ((await db().execute(sql`
        select extract(epoch from date_bin(${range.bucket}::interval, at, timestamptz '2000-01-01'))::bigint * 1000 as t,
               avg(in_bps)::real as "in", avg(out_bps)::real as "out"
        from interface_samples where interface_id = ${chosenIf.id} and at > ${since}
        group by 1 order by 1`)) as unknown as { t: string; in: number | null; out: number | null }[])
    : [];

  const name = displayName(d);
  const rangeLink = (k: keyof typeof RANGES) => `/devices/${id}?range=${k}${sp.if ? `&if=${sp.if}` : ""}`;

  return (
    <Page>
      <AutoRefresh seconds={60} />
      <PageHead
        back={{ href: "/devices", label: "All devices" }}
        title={
          <span style={{ ...s.row(space.sm) }}>
            <KindTile kind={d.kind} size={44} tone={d.monitored && d.status === "down" ? "bad" : undefined} />
            {name} <StatusPill status={d.status} paused={!d.monitored} />
          </span>
        }
        intro={
          <>
            <span style={mono}>{d.ip}</span> · {kindLabels[d.kind]}
            {d.status === "down" && d.statusChangedAt ? ` · down since ${timeAgo(d.statusChangedAt, now)}` : ""}
            {d.status === "up" ? ` · ${ms(d.latencyMs)}` : ""}
          </>
        }
        actions={<DeleteDevice id={id} name={name} />}
      />

      <div style={{ ...s.grid(400, space.lg), alignItems: "start" }}>
        <Panel title="Details">
          <Facts
            items={[
              ["IP address", <span key="ip" style={mono}>{d.ip}</span>],
              ["Host name", d.hostname],
              ["MAC address", d.mac ? <span key="mac" style={mono}>{d.mac}</span> : null],
              ["Vendor", d.vendor],
              ["Type", <KindLabel key="type" kind={d.kind} size={24} sub={d.kindLocked ? "Set by hand" : null} />],
              ["Operating system", d.os],
              ["Model", d.model],
              ["Firmware", d.firmware],
              ["Subnet", subnet ? `${subnet.cidr}${subnet.name ? ` · ${subnet.name}` : ""}` : "Outside known subnets"],
              [
                "Connected to",
                uplink ? (
                  <span key="up">
                    <Link href={`/devices/${uplink.id}`} style={{ color: color.link }}>
                      {displayName(uplink)}
                    </Link>
                    {d.uplinkPort ? ` · ${d.uplinkPort}` : ""}
                  </span>
                ) : null,
              ],
              ["Found by", <Sources key="src" sources={d.sources} />],
              ["First seen", d.firstSeenAt.toLocaleString()],
              ["Last seen", d.lastSeenAt ? `${timeAgo(d.lastSeenAt, now)} (${d.lastSeenAt.toLocaleString()})` : "Never answered"],
              ...(d.adDn ? ([["AD object", <span key="dn" style={{ fontSize: "0.85rem" }}>{d.adDn}</span>], ["Last AD logon", d.adLastLogonAt?.toLocaleDateString() ?? null]] as [string, ReactNode][]) : []),
              ...(d.unifiId ? ([["UniFi state", d.unifiState], ["UniFi clients", d.unifiClients ?? null]] as [string, ReactNode][]) : []),
              ...(d.notes ? ([["Notes", <span key="n" style={{ whiteSpace: "pre-wrap" }}>{d.notes}</span>]] as [string, ReactNode][]) : []),
            ]}
          />
        </Panel>

        <Panel title="Settings">
          <EditDevice
            device={{ id: d.id, name: d.name ?? "", kind: d.kindLocked ? d.kind : "auto", monitored: d.monitored, notes: d.notes, snmpProfileId: d.snmpProfileId ? String(d.snmpProfileId) : "auto" }}
            profiles={profiles.map((p) => ({ value: String(p.id), label: p.name }))}
            placeholderName={d.hostname?.split(".")[0] || d.sysName || d.ip}
          />
        </Panel>
      </div>

      <Panel
        title={`Response time · last ${range.label}`}
        actions={
          <div style={s.row(space.sm)}>
            {availability !== null ? <Badge tone={availability >= 99.5 ? "ok" : availability >= 95 ? "warn" : "bad"}>{availability.toFixed(availability === 100 ? 0 : 2)}% answered</Badge> : null}
            <RangeTabs current={rangeKey} href={rangeLink} />
          </div>
        }
      >
        <TimeChart
          label={`Average response time for ${name} over the last ${range.label}`}
          times={latency.map((r) => Number(r.t))}
          series={[{ name: "Response time", values: latency.map((r) => (r.avg === null ? null : Number(r.avg))) }]}
          failures={latency.map((r) => r.failed)}
          unit="ms"
        />
      </Panel>

      {d.snmpProfileId || d.sysDescr ? (
        <Panel title="SNMP">
          <Facts
            items={[
              ["Profile", profile?.name ?? "—"],
              ["System name", d.sysName],
              ["Description", d.sysDescr],
              ["Location", d.sysLocation],
              ["Contact", d.sysContact],
              ["Uptime", d.uptimeSec !== null ? duration(d.uptimeSec) : null],
              ["Last polled", timeAgo(d.snmpPolledAt, now)],
              ...(d.snmpError ? ([["Last error", <span key="e" style={{ color: color.bad }}>{d.snmpError}</span>]] as [string, ReactNode][]) : []),
            ]}
          />
        </Panel>
      ) : null}

      {chosenIf ? (
        <Panel title={`Traffic · ${chosenIf.name}${chosenIf.alias ? ` (${chosenIf.alias})` : ""} · last ${range.label}`} actions={<RangeTabs current={rangeKey} href={rangeLink} />}>
          <TimeChart
            label={`Inbound and outbound traffic on ${chosenIf.name} over the last ${range.label}`}
            times={traffic.map((r) => Number(r.t))}
            series={[
              { name: "In", values: traffic.map((r) => (r.in === null ? null : Number(r.in))) },
              { name: "Out", values: traffic.map((r) => (r.out === null ? null : Number(r.out))) },
            ]}
            unit="bps"
          />
        </Panel>
      ) : null}

      {ifs.length ? (
        <Panel title={`Interfaces (${ifs.length})`} pad={false}>
          <TableWrap>
            <thead>
              <tr>
                <th style={th}>Interface</th>
                <th style={th}>Description</th>
                <th style={th}>Link</th>
                <th style={th}>Speed</th>
                <th style={{ ...th, textAlign: "right" }}>In</th>
                <th style={{ ...th, textAlign: "right" }}>Out</th>
                <th style={{ ...th, textAlign: "right" }}>Errors</th>
              </tr>
            </thead>
            <tbody>
              {ifs.map((i) => (
                <tr key={i.id} style={i.id === chosenIf?.id ? { background: color.accentSoft } : undefined}>
                  <td style={td}>
                    <RowLink href={`/devices/${id}?range=${rangeKey}&if=${i.id}`} scroll={false}>
                      {i.name || `if${i.ifIndex}`}
                    </RowLink>
                  </td>
                  <td style={{ ...td, fontSize: "0.86rem" }}>{i.alias || (i.descr !== i.name ? i.descr : "")}</td>
                  <td style={td}>
                    {i.adminUp === false ? <Badge>Disabled</Badge> : i.operUp ? <Badge tone="ok">Up</Badge> : <Badge tone="neutral">Down</Badge>}
                  </td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{i.operUp ? speed(i.speedMbps) : "—"}</td>
                  <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{bps(i.inBps)}</td>
                  <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{bps(i.outBps)}</td>
                  <td style={{ ...td, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{(i.inErrors ?? 0) + (i.outErrors ?? 0) || "—"}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </Panel>
      ) : null}

      {attached.length ? (
        <Panel title={`Connected devices (${attached.length})`} pad={false}>
          <TableWrap>
            <thead>
              <tr>
                <th style={th}>Status</th>
                <th style={th}>Device</th>
                <th style={th}>IP</th>
                <th style={th}>Port</th>
              </tr>
            </thead>
            <tbody>
              {attached.map((a) => (
                <HoverRow key={a.id}>
                  <td style={td}>
                    <StatusPill status={a.status} paused={!a.monitored} />
                  </td>
                  <td style={td}>
                    <RowLink href={`/devices/${a.id}`}>
                      {displayName(a)}
                    </RowLink>
                  </td>
                  <td style={{ ...td, ...mono }}>{a.ip}</td>
                  <td style={td}>{a.uplinkPort ?? "—"}</td>
                </HoverRow>
              ))}
            </tbody>
          </TableWrap>
        </Panel>
      ) : null}

      <Panel title="Events" pad={false}>
        {log.length ? <EventList events={log} now={now} showDevice={false} /> : <Empty title="Nothing has happened to this device yet" />}
      </Panel>
    </Page>
  );
}

function RangeTabs({ current, href }: { current: keyof typeof RANGES; href: (k: keyof typeof RANGES) => string }) {
  return (
    <span style={{ display: "inline-flex", border: `1px solid ${color.border}`, borderRadius: 999, padding: 2 }}>
      {(Object.keys(RANGES) as (keyof typeof RANGES)[]).map((k) => (
        <Link
          key={k}
          href={href(k)}
          scroll={false}
          aria-current={k === current ? "true" : undefined}
          style={{
            display: "inline-flex",
            alignItems: "center",
            minHeight: 32,
            padding: "0 14px",
            borderRadius: 999,
            fontSize: "0.82rem",
            fontWeight: 650,
            textDecoration: "none",
            color: k === current ? color.accentStrong : color.muted,
            background: k === current ? color.accentSoft : "transparent",
          }}
        >
          {k}
        </Link>
      ))}
    </span>
  );
}

