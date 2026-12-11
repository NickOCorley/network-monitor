import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";
import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { configBackups, deviceSsh, devices, events, fdbEntries, interfaces, snmpProfiles, subnets, type Device, type Interface } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Facts, Page, PageHead, Panel, Sources, StatusPill, TableWrap, mono, td, th } from "@/components/bits";
import { KindLabel, KindTile } from "@/components/device-icon";
import { RowLink, HoverRow } from "@/components/interactive";
import { EventList } from "@/components/event-list";
import { TimeChart } from "@/components/time-chart";
import { requireUser } from "@/lib/auth";
import { bps, duration, kindLabels, ms, speed, timeAgo } from "@/lib/format";
import { ipSortKey, vendorFromMac } from "@/lib/net";
import { SwitchPorts, type PortAttachments, type PortInfo } from "@/components/switch-ports";
import { displayName } from "@/poller/inventory";
import { Badge } from "@/ui/components";
import { color, s, space } from "@/ui/theme";
import { defaultBackupCommands } from "@/lib/ssh";
import { Button } from "@/components/interactive";
import { BackupNow, DeleteDevice, EditDevice, ForgetHostKey, ForgetSshLogin, SeparateAddress, SshSettingsForm } from "./device-detail-forms";

type Params = { id: string };
type Search = { range?: string; if?: string; ifs?: string };

// ieee8023adLag, tunnel: switches pre-create dozens of these; unused ones are folded away.
const SPARE_LOGICAL_TYPES = new Set([161, 131]);
const isSpare = (i: Interface) => i.type !== null && SPARE_LOGICAL_TYPES.has(i.type) && !i.operUp && !i.alias;

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const id = Number((await params).id);
  const d = Number.isInteger(id) ? (await db().select().from(devices).where(eq(devices.id, id)).limit(1))[0] : undefined;
  return { title: d ? displayName(d) : "Device" };
}

const RANGES = { "24h": { hours: 24, bucket: "5 minutes", label: "24 hours" }, "7d": { hours: 168, bucket: "1 hour", label: "7 days" } } as const;

/** Types where "doesn't answer SNMP" is worth showing (PCs rarely run it). */
const SNMP_KINDS: string[] = ["firewall", "router", "switch", "ap", "storage", "printer", "unknown"];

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
  // Another address of a merged device: show the device.
  if (d.mergedIntoId) redirect(`/devices/${d.mergedIntoId}`);

  const [subnet, uplink, profile, profiles, ifs, attached, log, ssh, backups] = await Promise.all([
    d.subnetId ? db().select().from(subnets).where(eq(subnets.id, d.subnetId)).limit(1).then((r) => r[0]) : undefined,
    d.uplinkDeviceId ? db().select().from(devices).where(eq(devices.id, d.uplinkDeviceId)).limit(1).then((r) => r[0]) : undefined,
    d.snmpProfileId ? db().select().from(snmpProfiles).where(eq(snmpProfiles.id, d.snmpProfileId)).limit(1).then((r) => r[0]) : undefined,
    db().select({ id: snmpProfiles.id, name: snmpProfiles.name }).from(snmpProfiles).orderBy(asc(snmpProfiles.priority)),
    db().select().from(interfaces).where(eq(interfaces.deviceId, id)).orderBy(asc(interfaces.ifIndex)),
    db().select().from(devices).where(eq(devices.uplinkDeviceId, id)),
    db().select().from(events).where(eq(events.deviceId, id)).orderBy(desc(events.at)).limit(25),
    db().select().from(deviceSsh).where(eq(deviceSsh.deviceId, id)).limit(1).then((r) => r[0]),
    db()
      .select({ id: configBackups.id, at: configBackups.at, bytes: configBackups.bytes, added: configBackups.added, removed: configBackups.removed })
      .from(configBackups)
      .where(eq(configBackups.deviceId, id))
      .orderBy(desc(configBackups.at))
      .limit(30),
  ]);
  const hasLogin = Boolean(ssh?.username && (ssh.password || ssh.privateKey));
  const portView = d.kind === "switch" ? await switchPortView(d, ifs, attached) : null;
  const otherAddresses = await db()
    .select({ id: devices.id, ip: devices.ip, cidr: subnets.cidr, subnetName: subnets.name })
    .from(devices)
    .leftJoin(subnets, eq(devices.subnetId, subnets.id))
    .where(eq(devices.mergedIntoId, id));
  otherAddresses.sort((a, b) => ipSortKey(a.ip) - ipSortKey(b.ip));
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
  const rangeLink = (k: keyof typeof RANGES) => `/devices/${id}?range=${k}${sp.if ? `&if=${sp.if}` : ""}${sp.ifs === "all" ? "&ifs=all" : ""}`;
  const spare = ifs.filter(isSpare).length;
  const listedIfs = sp.ifs === "all" ? ifs : ifs.filter((i) => !isSpare(i));
  const spareLink = `/devices/${id}?range=${rangeKey}${sp.if ? `&if=${sp.if}` : ""}${sp.ifs === "all" ? "" : "&ifs=all"}`;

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
              [
                "Also at",
                otherAddresses.length ? (
                  <ul key="also" style={{ listStyle: "none", margin: 0, padding: 0, ...s.stack(4) }}>
                    {otherAddresses.map((a) => (
                      <li key={a.id} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "2px 10px" }}>
                        <span style={mono}>{a.ip}</span>
                        <span style={{ ...s.small, fontSize: "0.82rem" }}>{a.cidr ? `${a.cidr}${a.subnetName ? ` · ${a.subnetName}` : ""}` : "Outside known subnets"}</span>
                        <SeparateAddress id={a.id} ip={a.ip} name={name} />
                      </li>
                    ))}
                  </ul>
                ) : null,
              ],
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

      {portView ? (
        <Panel title="Ports">
          <SwitchPorts units={portView.units} hiddenUnits={portView.hiddenUnits} lags={portView.lags} attachments={portView.attachments} />
        </Panel>
      ) : null}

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

      <Panel
        title="SSH and configuration backups"
        actions={
          <div style={s.row(space.sm)}>
            {hasLogin && ssh?.backupEnabled ? <BackupNow id={id} /> : null}
            <Button href={`/devices/${id}/terminal`} newTab aria-label="Open terminal (opens in a new tab)">
              Open terminal
              <svg aria-hidden="true" width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
              </svg>
            </Button>
          </div>
        }
      >
        <div style={{ ...s.grid(340, space.xl), alignItems: "start" }}>
          <div style={s.stack(space.md)}>
            <Facts
              items={[
                ["Login", hasLogin ? <span key="l"><span style={mono}>{ssh!.username}</span>{ssh!.port !== 22 ? ` · port ${ssh!.port}` : ""} · {ssh!.privateKey ? "key" : "password"}</span> : <span key="l" style={{ color: color.muted }}>Not saved. The terminal asks each time.</span>],
                [
                  "Host key",
                  ssh?.hostKey ? (
                    <span key="h" style={{ ...s.row(6), flexWrap: "wrap" }}>
                      <span style={{ ...mono, whiteSpace: "normal", overflowWrap: "anywhere", fontSize: "0.78rem" }}>{ssh.hostKey}</span>
                      <ForgetHostKey id={id} />
                    </span>
                  ) : (
                    <span key="h" style={{ color: color.muted }}>Saved on the first connection</span>
                  ),
                ],
                [
                  "Backups",
                  ssh?.backupEnabled ? (
                    <span key="b">
                      Every day
                      {ssh.lastBackupAt ? (
                        <span style={{ display: "block", color: ssh.lastBackupOk ? color.muted : color.bad }}>
                          {ssh.lastBackupOk ? "Last run" : "Failed"} {timeAgo(ssh.lastBackupAt, now)}: {ssh.lastBackupMessage}
                        </span>
                      ) : (
                        <span style={{ display: "block", color: color.muted }}>Waiting for the first run</span>
                      )}
                    </span>
                  ) : (
                    <span key="b" style={{ color: color.muted }}>Off</span>
                  ),
                ],
              ]}
            />
            {hasLogin ? (
              <div>
                <ForgetSshLogin id={id} />
              </div>
            ) : null}
          </div>
          <SshSettingsForm
            id={id}
            defaultCommands={defaultBackupCommands(d)}
            ssh={{ port: ssh?.port ?? 22, username: ssh?.username ?? "", hasPassword: Boolean(ssh?.password), hasKey: Boolean(ssh?.privateKey), hasEnable: Boolean(ssh?.enablePassword), backupEnabled: ssh?.backupEnabled ?? false, backupCommands: ssh?.backupCommands ?? "" }}
          />
        </div>
      </Panel>

      {backups.length ? (
        <Panel title={`Saved configurations (${backups.length}${backups.length === 30 ? "+" : ""})`} pad={false}>
          <TableWrap>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={th}>Saved</th>
                  <th style={th}>Changes</th>
                  <th style={th}>Size</th>
                  <th style={{ ...th, textAlign: "right" }}>
                    <span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {backups.map((b, i) => (
                  <HoverRow key={b.id}>
                    <td style={td}>
                      <RowLink href={`/devices/${id}/configs/${b.id}`}>{b.at.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}</RowLink>
                      {i === 0 ? <span style={{ ...s.small, marginLeft: 8 }}>latest</span> : null}
                    </td>
                    <td style={{ ...td, ...mono }}>
                      {i === backups.length - 1 && b.removed === 0 && backups.length < 30 ? (
                        <span style={{ color: color.muted, fontFamily: "inherit" }}>first version</span>
                      ) : (
                        <>
                          <span style={{ color: color.ok }}>+{b.added}</span> <span style={{ color: color.bad }}>−{b.removed}</span>
                        </>
                      )}
                    </td>
                    <td style={{ ...td, ...mono }}>{b.bytes < 1024 ? `${b.bytes} B` : `${(b.bytes / 1024).toFixed(1)} KB`}</td>
                    <td style={{ ...td, textAlign: "right" }}>
                      <a href={`/api/devices/${id}/configs/${b.id}`} download style={{ color: color.link, fontWeight: 600, fontSize: "0.88rem" }}>
                        Download
                      </a>
                    </td>
                  </HoverRow>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </Panel>
      ) : null}

      {d.snmpProfileId || d.sysDescr || (d.snmpError && SNMP_KINDS.includes(d.kind)) ? (
        <Panel title="SNMP">
          <Facts
            items={[
              ["Profile", profile?.name ?? "—"],
              ["System name", d.sysName],
              ["Description", d.sysDescr],
              ["Location", d.sysLocation],
              ["Contact", d.sysContact],
              ["Uptime", d.uptimeSec !== null ? duration(d.uptimeSec) : null],
              ...(d.snmpProfileId ? ([["Last polled", timeAgo(d.snmpPolledAt, now)]] as [string, ReactNode][]) : []),
              ...(d.snmpError
                ? ([[d.snmpProfileId ? "Last error" : "Status", <span key="e" style={{ color: d.snmpProfileId ? color.bad : color.muted }}>{d.snmpError}{d.snmpTriedAt ? ` Last tried ${timeAgo(d.snmpTriedAt, now)}.` : ""}</span>]] as [string, ReactNode][])
                : []),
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
        <Panel title={`Interfaces (${listedIfs.length})`} pad={false}>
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
              {listedIfs.map((i) => (
                <tr key={i.id} style={i.id === chosenIf?.id ? { background: color.accentSoft } : undefined}>
                  <td style={td}>
                    <RowLink href={`/devices/${id}?range=${rangeKey}&if=${i.id}${sp.ifs === "all" ? "&ifs=all" : ""}`} scroll={false}>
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
          {spare ? (
            <p style={{ ...s.small, fontSize: "0.84rem", padding: "10px 18px", borderTop: `1px solid ${color.border}` }}>
              {sp.ifs === "all" ? "Including" : "Hiding"} {spare} unused interface{spare === 1 ? "" : "s"} (port channels and tunnels).{" "}
              <Link href={spareLink} scroll={false} style={{ color: color.accentStrong }}>
                {sp.ifs === "all" ? "Hide them" : "Show them"}
              </Link>
            </p>
          ) : null}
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


/* ------------------------------ Switch port view ------------------------------ */

// ethernetCsmacd, fastEther, fastEtherFX, gigabitEthernet.
const ETHERNET_TYPES = new Set([6, 62, 69, 117]);
const LAG_TYPE = 161;

/** "gi1/0/" of gi1/0/17: ports sharing a prefix form one row of jacks. */
const portPrefix = (name: string) => name.replace(/\d+$/, "");
const portNumber = (i: Interface) => Number(i.name.match(/(\d+)$/)?.[1] ?? i.ifIndex);
/** Stack unit: the first number of a name with several (gi2/1/5 → 2). */
const portUnit = (name: string) => {
  const nums = name.match(/\d+/g);
  return nums && nums.length >= 2 ? nums[0]! : "";
};
function comparePorts(a: Interface, b: Interface) {
  return portPrefix(a.name) === portPrefix(b.name) ? portNumber(a) - portNumber(b) || a.ifIndex - b.ifIndex : a.ifIndex - b.ifIndex;
}

/** Ports, port channels and what the switch has seen on each port (MAC table + UniFi placement). */
async function switchPortView(sw: Device, ifs: Interface[], placed: Device[]) {
  const eth = ifs.filter((i) => i.type !== null && ETHERNET_TYPES.has(i.type)).sort(comparePorts);
  if (eth.length < 4) return null;
  const lagIfs = ifs.filter((i) => i.type === LAG_TYPE && (i.operUp || i.alias)).sort((a, b) => a.ifIndex - b.ifIndex);
  // Groups of jacks: one per name prefix, in interface order (gi1/1/*, then te1/1/*, then gi2/1/*…).
  const groups = new Map<string, Interface[]>();
  for (const i of [...eth].sort((a, b) => a.ifIndex - b.ifIndex)) groups.set(portPrefix(i.name), [...(groups.get(portPrefix(i.name)) ?? []), i]);
  for (const g of groups.values()) g.sort(comparePorts);
  // The biggest group in a unit gets bare numbers; others keep their letters (te1, te2).
  const mainPrefix = new Map<string, string>();
  for (const [prefix, g] of groups) {
    const u = portUnit(prefix + "0");
    const cur = mainPrefix.get(u);
    if (!cur || groups.get(cur)!.length < g.length) mainPrefix.set(u, prefix);
  }
  const info = (i: Interface, lag: boolean): PortInfo => ({
    ifIndex: i.ifIndex,
    name: i.name || `if${i.ifIndex}`,
    label: lag || mainPrefix.get(portUnit(i.name)) === portPrefix(i.name) ? String(portNumber(i)) : `${portPrefix(i.name).replace(/[^a-z]/gi, "").toLowerCase()}${portNumber(i)}`,
    alias: i.alias,
    up: Boolean(i.operUp),
    adminUp: i.adminUp !== false,
    speedMbps: i.speedMbps,
    inBps: i.inBps,
    outBps: i.outBps,
    lag,
  });

  const fdb = await db().select().from(fdbEntries).where(eq(fdbEntries.switchDeviceId, sw.id));
  const macs = [...new Set(fdb.map((f) => f.mac))];
  // A merged address stands for its main device.
  const byMac = new Map<string, Device>();
  if (macs.length) {
    const rows = await db().select().from(devices).where(inArray(devices.mac, macs));
    const mainIds = [...new Set(rows.filter((r) => r.mergedIntoId).map((r) => r.mergedIntoId!))];
    const mains = mainIds.length ? await db().select().from(devices).where(inArray(devices.id, mainIds)) : [];
    const mainById = new Map(mains.map((m) => [m.id, m]));
    for (const r of rows) {
      const dev = r.mergedIntoId ? mainById.get(r.mergedIntoId) : r;
      if (dev && r.mac && (!byMac.has(r.mac) || !r.mergedIntoId)) byMac.set(r.mac, dev);
    }
  }

  const attachments: Record<number, PortAttachments> = {};
  const slot = (ifIndex: number) => (attachments[ifIndex] ??= { devices: [], macs: [], vlans: [] });
  const addDevice = (ifIndex: number, dev: Device) => {
    const a = slot(ifIndex);
    if (dev.id === sw.id || a.devices.some((x) => x.id === dev.id)) return;
    a.devices.push({ id: dev.id, name: displayName(dev), ip: dev.ip, kind: dev.kind, mac: dev.mac, vendor: dev.vendor });
  };
  const byName = new Map([...eth, ...lagIfs].map((i) => [i.name, i.ifIndex]));
  for (const f of fdb) {
    const ifIndex = f.ifIndex ?? (f.port ? byName.get(f.port) : undefined);
    if (ifIndex === undefined || ifIndex === null) continue;
    const a = slot(ifIndex);
    if (f.vlan !== null && !a.vlans.includes(f.vlan)) a.vlans.push(f.vlan);
    const dev = byMac.get(f.mac);
    if (dev) addDevice(ifIndex, dev);
    else if (!a.macs.some((m) => m.mac === f.mac)) a.macs.push({ mac: f.mac, vendor: vendorFromMac(f.mac), vlan: f.vlan });
  }
  // Devices placed on a port by UniFi (or an earlier MAC table read).
  for (const p of placed) {
    if (p.mergedIntoId || !p.uplinkPort) continue;
    const ifIndex = byName.get(p.uplinkPort);
    if (ifIndex !== undefined) addDevice(ifIndex, p);
  }
  for (const a of Object.values(attachments)) {
    a.devices.sort((x, y) => ipSortKey(x.ip) - ipSortKey(y.ip));
    a.vlans.sort((x, y) => x - y);
    a.macs.sort((x, y) => x.mac.localeCompare(y.mac));
  }
  // Stack units: a stackable switch lists ports for members that aren't there. Hide units with no
  // link up and nothing seen on them (but always show the first).
  const units: { name: string; groups: PortInfo[][] }[] = [];
  for (const [prefix, g] of groups) {
    const u = portUnit(prefix + "0");
    let unit = units.find((x) => x.name === u);
    if (!unit) units.push((unit = { name: u, groups: [] }));
    unit.groups.push(g.map((i) => info(i, false)));
  }
  const used = (x: (typeof units)[number]) => x.groups.some((g) => g.some((p) => p.up || attachments[p.ifIndex]));
  const shown = units.filter((x, i) => i === 0 || used(x));
  const hidden = units.filter((x) => !shown.includes(x)).map((x) => x.name);
  return { units: shown, hiddenUnits: hidden, lags: lagIfs.map((i) => info(i, true)), attachments };
}
