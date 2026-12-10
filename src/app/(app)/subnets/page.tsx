import type { Metadata } from "next";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { devices, subnets } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Page, PageHead, Panel, TableWrap, mono, td, th } from "@/components/bits";
import { RowLink, HoverRow } from "@/components/interactive";
import { requireUser } from "@/lib/auth";
import { timeAgo } from "@/lib/format";
import { ipSortKey, parseCidr } from "@/lib/net";
import { s, space } from "@/ui/theme";
import { AddSubnetForm, SubnetActions } from "./subnet-forms";

export const metadata: Metadata = { title: "Subnets" };

export default async function SubnetsPage() {
  await requireUser();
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
                      <RowLink href={`/devices?subnet=${sn.id}`} style={{ ...mono }}>
                        {sn.cidr}
                      </RowLink>
                      <div style={{ ...s.small, fontSize: "0.8rem" }}>
                        {sn.name ? `${sn.name} · ` : ""}
                        {(size > 2 ? size - 2 : size).toLocaleString()} addresses
                      </div>
                    </td>
                    <td style={td}>{sn.vlan ?? "—"}</td>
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

      <Panel title="Add a subnet">
        <div style={s.stack(space.md)}>
          <AddSubnetForm />
        </div>
      </Panel>
    </Page>
  );
}
