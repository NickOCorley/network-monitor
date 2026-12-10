import type { Metadata } from "next";
import Link from "next/link";
import { and, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { DEVICE_KINDS, devices, subnets } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Page, PageHead, Panel, Sources, StatusPill, TableWrap, mono, td, th } from "@/components/bits";
import { requireUser } from "@/lib/auth";
import { kindLabels, ms, timeAgo } from "@/lib/format";
import { ipSortKey } from "@/lib/net";
import { displayName } from "@/poller/inventory";
import { Button, RowLink, HoverRow } from "@/components/interactive";
import { Input } from "@/ui/form";
import { Select } from "@/ui/select";
import { color, s, space } from "@/ui/theme";
import { AddDeviceForm, RemoveStale } from "./device-forms";

export const metadata: Metadata = { title: "Devices" };

type Search = { q?: string; status?: string; kind?: string; subnet?: string; source?: string };

export default async function DevicesPage({ searchParams }: { searchParams: Promise<Search> }) {
  await requireUser();
  const sp = await searchParams;
  const now = Date.now();
  const q = sp.q?.trim() ?? "";

  const where: SQL[] = [];
  if (q) {
    const like = `%${q}%`;
    where.push(or(ilike(devices.ip, like), ilike(devices.name, like), ilike(devices.hostname, like), ilike(devices.mac, like), ilike(devices.sysName, like), ilike(devices.vendor, like), ilike(devices.os, like), ilike(devices.notes, like))!);
  }
  if (sp.status === "up" || sp.status === "down" || sp.status === "unknown") where.push(and(eq(devices.status, sp.status), eq(devices.monitored, true))!);
  if (sp.status === "paused") where.push(eq(devices.monitored, false));
  if (sp.status === "stale") where.push(sql`coalesce(${devices.lastSeenAt}, ${devices.firstSeenAt}) < now() - interval '14 days'`);
  if (sp.kind && (DEVICE_KINDS as readonly string[]).includes(sp.kind)) where.push(eq(devices.kind, sp.kind as (typeof DEVICE_KINDS)[number]));
  if (sp.subnet === "none") where.push(sql`${devices.subnetId} is null`);
  else if (sp.subnet && Number(sp.subnet)) where.push(eq(devices.subnetId, Number(sp.subnet)));
  if (sp.source) where.push(sql`${sp.source} = any(${devices.sources})`);

  const uplink = alias(devices, "uplink");
  const rows = await db()
    .select({ d: devices, uplinkName: uplink.name, uplinkHost: uplink.hostname, uplinkSys: uplink.sysName, uplinkIp: uplink.ip })
    .from(devices)
    .leftJoin(uplink, eq(devices.uplinkDeviceId, uplink.id))
    .where(where.length ? and(...where) : undefined)
    .limit(2000);
  rows.sort((a, b) => ipSortKey(a.d.ip) - ipSortKey(b.d.ip));

  const subnetList = await db().select({ id: subnets.id, cidr: subnets.cidr, name: subnets.name }).from(subnets);
  subnetList.sort((a, b) => ipSortKey(a.cidr.split("/")[0]!) - ipSortKey(b.cidr.split("/")[0]!));
  const [{ stale } = { stale: 0 }] = await db()
    .select({ stale: sql<number>`count(*)::int` })
    .from(devices)
    .where(sql`coalesce(${devices.lastSeenAt}, ${devices.firstSeenAt}) < now() - interval '14 days'`);

  const filtered = Boolean(q || sp.status || sp.kind || sp.subnet || sp.source);

  return (
    <Page>
      <AutoRefresh seconds={60} />
      <PageHead title="Devices" intro={`${rows.length} ${filtered ? "matching" : "known"} device${rows.length === 1 ? "" : "s"}. Click one for details, charts and settings.`} />

      <form method="get" noValidate style={{ ...s.grid(190, space.sm), alignItems: "end" }}>
        <Input name="q" defaultValue={q} placeholder="Search name, IP, MAC, OS…" aria-label="Search devices" />
        <Select
          name="status"
          label="Status"
          defaultValue={sp.status ?? ""}
          placeholder="Any status"
          submitOnChange
          options={[
            { value: "up", label: "Up" },
            { value: "down", label: "Down" },
            { value: "unknown", label: "Not checked" },
            { value: "paused", label: "Not monitored" },
            { value: "stale", label: "Not seen in 14+ days" },
          ]}
        />
        <Select name="kind" label="Type" defaultValue={sp.kind ?? ""} placeholder="Any type" submitOnChange options={DEVICE_KINDS.map((k) => ({ value: k, label: kindLabels[k]! }))} />
        <Select
          name="subnet"
          label="Subnet"
          defaultValue={sp.subnet ?? ""}
          placeholder="Any subnet"
          submitOnChange
          options={[...subnetList.map((x) => ({ value: String(x.id), label: x.name ? `${x.cidr} · ${x.name}` : x.cidr })), { value: "none", label: "Outside known subnets" }]}
        />
        <Select
          name="source"
          label="Found by"
          defaultValue={sp.source ?? ""}
          placeholder="Any source"
          submitOnChange
          options={[
            { value: "scan", label: "Subnet scan" },
            { value: "ad", label: "Active Directory" },
            { value: "unifi", label: "UniFi" },
            { value: "snmp", label: "SNMP" },
            { value: "manual", label: "Added by hand" },
          ]}
        />
        <div style={s.row(space.sm)}>
          <Button type="submit">Search</Button>
          {filtered ? (
            <Button href="/devices" variant="ghost">
              Clear
            </Button>
          ) : null}
        </div>
      </form>

      <Panel pad={false}>
        {rows.length === 0 ? (
          <Empty title={filtered ? "No devices match" : "No devices yet"}>
            {filtered ? "Try a different search or clear the filters." : "Add a subnet to sweep, or add a device by hand below."}
          </Empty>
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <th style={th}>Status</th>
                <th style={th}>Device</th>
                <th style={th}>IP</th>
                <th style={th}>MAC / vendor</th>
                <th style={th}>Type</th>
                <th style={th}>Connected to</th>
                <th style={th}>Found by</th>
                <th style={{ ...th, textAlign: "right" }}>Latency</th>
                <th style={th}>Last seen</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ d, uplinkName, uplinkHost, uplinkSys, uplinkIp }) => (
                <HoverRow key={d.id}>
                  <td style={td}>
                    <StatusPill status={d.status} paused={!d.monitored} />
                  </td>
                  <td style={{ ...td, minWidth: 180 }}>
                    <RowLink href={`/devices/${d.id}`}>
                      {displayName(d)}
                    </RowLink>
                    {d.hostname && d.hostname !== displayName(d) ? <div style={{ ...s.small, fontSize: "0.8rem" }}>{d.hostname}</div> : null}
                  </td>
                  <td style={{ ...td, ...mono }}>{d.ip}</td>
                  <td style={td}>
                    <div style={mono}>{d.mac ?? "—"}</div>
                    {d.vendor ? <div style={{ ...s.small, fontSize: "0.8rem" }}>{d.vendor}</div> : null}
                  </td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{kindLabels[d.kind]}</td>
                  <td style={{ ...td, fontSize: "0.86rem" }}>
                    {d.uplinkDeviceId && uplinkIp ? (
                      <>
                        <Link href={`/devices/${d.uplinkDeviceId}`} style={{ color: color.link, textDecoration: "none" }}>
                          {uplinkName || uplinkHost?.split(".")[0] || uplinkSys || uplinkIp}
                        </Link>
                        {d.uplinkPort ? <div style={{ ...s.small, fontSize: "0.8rem" }}>{d.uplinkPort}</div> : null}
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td style={td}>
                    <Sources sources={d.sources} />
                  </td>
                  <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{d.status === "up" ? ms(d.latencyMs) : "—"}</td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{timeAgo(d.lastSeenAt, now)}</td>
                </HoverRow>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Panel>

      <div style={{ ...s.grid(360, space.lg), alignItems: "start" }}>
        <Panel title="Add a device by hand">
          <AddDeviceForm />
        </Panel>
        <Panel title="Clean up">
          <RemoveStale count={stale} />
        </Panel>
      </div>
    </Page>
  );
}
