import type { Metadata } from "next";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { devices, subnets } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Page, PageHead, Panel, TableWrap, mono, td, th } from "@/components/bits";
import { Button, RowLink, HoverRow } from "@/components/interactive";
import { requireUser } from "@/lib/auth";
import { timeAgo } from "@/lib/format";
import { addressLookup, sourceNames, subnetUsage, usableSize } from "@/lib/ipam";
import { ipSortKey, parseCidr } from "@/lib/net";
import { HistoryTable } from "@/components/address-history";
import { Input } from "@/ui/form";
import { color, radius, s, space } from "@/ui/theme";
import { AddSubnetForm, SubnetActions } from "./subnet-forms";

export const metadata: Metadata = { title: "Subnets" };

/** A thin bar for how full a subnet is; the number beside it says the same. */
function UsageBar({ used, size }: { used: number; size: number }) {
  const pct = size ? Math.min(100, (used / size) * 100) : 0;
  const fg = pct >= 90 ? color.bad : pct >= 80 ? color.warn : color.accent;
  return (
    <div style={{ minWidth: 140 }}>
      <div style={{ fontSize: "0.88rem", fontVariantNumeric: "tabular-nums" }}>
        {used.toLocaleString()} of {size.toLocaleString()} <span style={{ ...s.small, color: pct >= 80 ? fg : undefined, fontWeight: pct >= 80 ? 650 : undefined }}>({Math.round(pct)}%)</span>
      </div>
      <span role="meter" aria-label="Addresses in use" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} style={{ display: "block", height: 6, marginTop: 4, borderRadius: radius.pill, background: color.sunken, overflow: "hidden" }}>
        <span style={{ display: "block", height: "100%", width: `${pct}%`, background: fg, borderRadius: radius.pill }} />
      </span>
    </div>
  );
}

export default async function SubnetsPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  await requireUser();
  const q = ((await searchParams).q ?? "").trim();
  const lookup = q ? await addressLookup(q) : null;
  const lookupNames = lookup ? await sourceNames(lookup.rows.flatMap((r) => r.sources)) : new Map<string, string>();
  const lookupDevices = lookup?.rows.length
    ? new Map((await db().select({ id: devices.id, ip: devices.ip, mergedIntoId: devices.mergedIntoId }).from(devices).where(inArray(devices.ip, lookup.rows.map((r) => r.ip)))).map((d) => [d.ip, d.mergedIntoId ?? d.id]))
    : new Map<string, number>();
  const usage = await subnetUsage();
  const now = Date.now();
  const rows = await db()
    .select({
      s: subnets,
      total: sql<number>`count(${devices.id})::int`,
      up: sql<number>`count(${devices.id}) filter (where ${devices.status} = 'up')::int`,
    })
    .from(subnets)
    .leftJoin(devices, eq(devices.subnetId, subnets.id))
    .groupBy(subnets.id);
  rows.sort((a, b) => ipSortKey(a.s.cidr.split("/")[0]!) - ipSortKey(b.s.cidr.split("/")[0]!));

  return (
    <Page>
      <AutoRefresh seconds={20} />
      <PageHead
        title="Subnets"
        intro="Each subnet is swept on its own schedule: every address gets a ping, then a TCP check on common ports (SMB, RDP, SSH, HTTP/S) for hosts that drop ping. New responders are added as devices."
      />

      <Panel pad={false}>
        {rows.length === 0 ? (
          <Empty title="No subnets yet">Add your first network below, for example your server VLAN.</Empty>
        ) : (
          <TableWrap>
            <thead>
              <tr>
                <th style={th}>Network</th>
                <th style={th}>VLAN</th>
                <th style={th}>Addresses in use</th>
                <th style={th}>Devices up / known</th>
                <th style={th}>Last scan</th>
                <th style={th}>Schedule</th>
                <th style={th}>
                  <span style={s.srOnly}>Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ s: sn, total, up }) => {
                const size = parseCidr(sn.cidr)?.size ?? 0;
                const scanning = sn.scanRequestedAt && (!sn.lastScanAt || sn.scanRequestedAt > sn.lastScanAt);
                return (
                  <HoverRow key={sn.id}>
                    <td style={td}>
                      <RowLink href={`/subnets/${sn.id}`} style={{ ...mono }}>
                        {sn.cidr}
                      </RowLink>
                      <div style={{ ...s.small, fontSize: "0.8rem" }}>
                        {sn.name ? `${sn.name} · ` : ""}
                        {(size > 2 ? size - 2 : size).toLocaleString()} addresses
                      </div>
                    </td>
                    <td style={td}>{sn.vlan ?? "—"}</td>
                    <td style={td}>
                      <UsageBar used={usage.get(sn.id) ?? 0} size={usableSize(parseCidr(sn.cidr)!)} />
                    </td>
                    <td style={{ ...td, fontVariantNumeric: "tabular-nums" }}>
                      {up} / {total}
                    </td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>
                      {scanning ? (
                        <strong>Scanning…</strong>
                      ) : (
                        <>
                          {timeAgo(sn.lastScanAt, now)}
                          {sn.lastScanAt && sn.lastScanFound !== null ? (
                            <div style={{ ...s.small, fontSize: "0.8rem" }}>
                              {sn.lastScanFound} responded{sn.lastScanMs ? ` in ${Math.max(1, Math.round(sn.lastScanMs / 1000))}s` : ""}
                            </div>
                          ) : null}
                        </>
                      )}
                    </td>
                    <td style={{ ...td, minWidth: 200 }} colSpan={2}>
                      <SubnetActions id={sn.id} cidr={sn.cidr} enabled={sn.scanEnabled} interval={sn.scanIntervalMin} scanning={Boolean(scanning)} />
                    </td>
                  </HoverRow>
                );
              })}
            </tbody>
          </TableWrap>
        )}
      </Panel>

      <Panel id="lookup" title="Look up an IP or MAC address">
        <div style={s.stack(space.md)}>
          <form method="get" action="/subnets#lookup" style={{ ...s.row(space.sm), flexWrap: "wrap" }}>
            <label htmlFor="ipam-q" style={s.srOnly}>
              IP or MAC address
            </label>
            <Input id="ipam-q" name="q" defaultValue={q} placeholder="10.0.0.50 or 00:11:22:33:44:55" autoComplete="off" spellCheck={false} style={{ maxWidth: 320 }} />
            <Button type="submit" variant="secondary">
              Look up
            </Button>
          </form>
          <p style={{ ...s.small, margin: 0 }}>Which machines have had an address, and which addresses a machine has had, from router ARP tables, the monitor&apos;s own ARP table, UniFi and NetBIOS. Kept for a year.</p>
          {q && !lookup ? <p style={{ margin: 0, color: color.bad }}>Enter an IPv4 address or a MAC address.</p> : null}
        </div>
        {lookup ? (
          lookup.rows.length ? (
            <div style={{ marginTop: space.md }}>
              <HistoryTable rows={lookup.rows} show={lookup.kind === "ip" ? "mac" : "ip"} names={lookupNames} current={lookup.rows[0] && now - lookup.rows[0].lastSeenAt.getTime() < 86_400_000 ? (lookup.kind === "ip" ? lookup.rows[0].mac : lookup.rows[0].ip) : null} deviceByIp={lookupDevices} />
            </div>
          ) : (
            <p style={{ ...s.small, marginTop: space.md }}>Nothing has seen {lookup.value} yet.</p>
          )
        ) : null}
      </Panel>

      <Panel title="Add a subnet">
        <div style={s.stack(space.md)}>
          <AddSubnetForm />
        </div>
      </Panel>
    </Page>
  );
}
