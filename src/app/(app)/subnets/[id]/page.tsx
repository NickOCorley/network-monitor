import type { Metadata } from "next";
import { eq } from "drizzle-orm";
import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/db";
import { subnets } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Page, PageHead, Panel, Stat, TableWrap, mono, td, th } from "@/components/bits";
import { requireUser } from "@/lib/auth";
import { timeAgo } from "@/lib/format";
import { freeAddresses, IN_USE_DAYS, sourceNames, subnetAddresses, usableSize, type AddressCell, type AddressState } from "@/lib/ipam";
import { parseCidr, vendorFromMac } from "@/lib/net";
import { displayName } from "@/poller/inventory";
import { color, font, mix, radius, s, space } from "@/ui/theme";
import { CheckFree } from "../ipam-forms";

export const metadata: Metadata = { title: "Subnet" };

/** The map is drawn for subnets up to this size; bigger ones get the lists only. */
const MAP_LIMIT = 1024;

const STATES: Record<AddressState, { label: string; fg: string; bg: string; border: string; dashed?: boolean }> = {
  up: { label: "Up", fg: color.ok, bg: color.okBg, border: mix(color.ok, 40) },
  down: { label: "Down", fg: color.bad, bg: color.badBg, border: mix(color.bad, 40) },
  seen: { label: "In an ARP table only", fg: color.info, bg: color.infoBg, border: mix(color.info, 40) },
  stale: { label: `Not seen for ${IN_USE_DAYS}+ days`, fg: color.muted, bg: color.surface, border: color.borderStrong, dashed: true },
  free: { label: "Free", fg: color.muted, bg: color.surface, border: color.border },
  reserved: { label: "Network / broadcast", fg: color.muted, bg: color.sunken, border: color.sunken },
};

function describe(c: AddressCell, now: number): string {
  const who = c.device ? displayName(c.device) : null;
  const parts = [c.ip, STATES[c.state].label, who, c.mac ? `${c.mac}${vendorFromMac(c.mac) ? ` (${vendorFromMac(c.mac)})` : ""}` : null, c.lastSeenAt && c.state !== "up" ? `last seen ${timeAgo(c.lastSeenAt, now)}` : null, c.conflict ? "IP CONFLICT" : null];
  return parts.filter(Boolean).join(" · ");
}

function Cell({ c, label, now }: { c: AddressCell; label: string; now: number }) {
  const st = STATES[c.state];
  const style = {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    height: 30,
    borderRadius: radius.sm,
    border: `${c.conflict ? 2 : 1}px ${st.dashed ? "dashed" : "solid"} ${c.conflict ? color.bad : st.border}`,
    background: st.bg,
    color: st.fg,
    fontFamily: font.mono,
    fontSize: "0.72rem",
    fontWeight: c.state === "up" || c.state === "down" ? 700 : 500,
    textDecoration: "none",
    minWidth: 0,
  } as const;
  const title = describe(c, now);
  return c.href ? (
    <Link href={c.href} title={title} aria-label={title} style={style}>
      {label}
    </Link>
  ) : (
    <span title={title} aria-label={title} role="img" style={style}>
      {label}
    </span>
  );
}

export default async function SubnetPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const [sn] = await db().select().from(subnets).where(eq(subnets.id, id));
  if (!sn) notFound();
  const cidr = parseCidr(sn.cidr)!;
  const now = Date.now();
  const { cells, conflicts, truncated } = await subnetAddresses(sn.cidr);
  const count = (st: AddressState) => cells.filter((c) => c.state === st).length;
  const inUse = count("up") + count("down") + count("seen");
  const size = usableSize(cidr);
  const free = freeAddresses(cells);
  const names = await sourceNames(conflicts.map((c) => c.source));
  // Label cells by the octets that change across the subnet.
  const octets = cidr.prefix >= 24 ? 1 : 2;
  const label = (ip: string) => ip.split(".").slice(-octets).join(".");

  return (
    <Page>
      <AutoRefresh seconds={60} />
      <PageHead
        back={{ href: "/subnets", label: "Subnets" }}
        title={<span style={{ fontFamily: font.mono }}>{sn.cidr}</span>}
        intro={`${sn.name ? `${sn.name} · ` : ""}${sn.vlan ? `VLAN ${sn.vlan} · ` : ""}An address is in use when a device answered from it, or it was in an ARP table, in the last ${IN_USE_DAYS} days.`}
        actions={
          <Link href={`/devices?subnet=${sn.id}`} style={{ color: color.link, fontWeight: 650 }}>
            Devices in this subnet
          </Link>
        }
      />

      <div style={s.grid(180, space.md)}>
        <Stat label="In use" value={`${inUse} / ${size.toLocaleString()}`} detail={`${Math.round((inUse / Math.max(1, size)) * 100)}% of the subnet`} tone={inUse / size >= 0.9 ? "bad" : inUse / size >= 0.8 ? "warn" : "accent"} />
        <Stat label="Free" value={count("free").toLocaleString()} detail={count("stale") ? `plus ${count("stale")} unused for ${IN_USE_DAYS}+ days` : "never seen in use"} tone="ok" />
        <Stat label="Up now" value={count("up")} detail={count("down") ? `${count("down")} known but down` : "every known device answers"} />
        {conflicts.length ? <Stat label="IP conflicts" value={conflicts.length} tone="bad" detail="two devices on one address" /> : null}
      </div>

      {conflicts.length ? (
        <Panel title="IP address conflicts" pad={false}>
          <TableWrap>
            <thead>
              <tr>
                <th style={th}>Address</th>
                <th style={th}>MAC addresses answering</th>
                <th style={th}>Since</th>
                <th style={th}>Seen by</th>
              </tr>
            </thead>
            <tbody>
              {conflicts.map((c) => (
                <tr key={c.id}>
                  <td style={td}>
                    <Link href={`/subnets?q=${c.ip}`} style={{ ...mono, color: color.link }}>
                      {c.ip}
                    </Link>
                  </td>
                  <td style={{ ...td, fontSize: "0.86rem" }}>
                    {c.macs.map((m) => (
                      <div key={m}>
                        <span style={mono}>{m}</span> {vendorFromMac(m) ? <span style={s.small}>{vendorFromMac(m)}</span> : null}
                      </div>
                    ))}
                  </td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{timeAgo(c.detectedAt, now)}</td>
                  <td style={td}>{names.get(c.source) ?? c.source}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </Panel>
      ) : null}

      {cidr.size <= MAP_LIMIT ? (
        <Panel title="Address map">
          <div style={s.stack(space.md)}>
            <div style={{ display: "grid", gridTemplateColumns: `repeat(auto-fill, minmax(${octets === 1 ? 38 : 52}px, 1fr))`, gap: 4 }}>
              {cells.map((c) => (
                <Cell key={c.ip} c={c} label={label(c.ip)} now={now} />
              ))}
            </div>
            <div style={{ ...s.row(space.md), fontSize: "0.82rem" }}>
              {(Object.keys(STATES) as AddressState[]).map((k) => (
                <span key={k} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <span aria-hidden="true" style={{ width: 14, height: 14, borderRadius: 3, background: STATES[k].bg, border: `1px ${STATES[k].dashed ? "dashed" : "solid"} ${STATES[k].border}` }} />
                  {STATES[k].label} ({count(k)})
                </span>
              ))}
              {conflicts.length ? (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <span aria-hidden="true" style={{ width: 14, height: 14, borderRadius: 3, border: `2px solid ${color.bad}` }} />
                  IP conflict
                </span>
              ) : null}
            </div>
          </div>
        </Panel>
      ) : null}

      <Panel title="Free addresses" pad={false}>
        {free.length ? (
          <>
            <p style={{ ...s.small, margin: 0, padding: "12px 18px" }}>
              The first addresses nothing has answered from{count("stale") ? `, then ones unused for ${IN_USE_DAYS}+ days` : ""}.{truncated ? ` Only the first ${cells.length.toLocaleString()} addresses of this subnet are looked at.` : ""} Check pings one before you hand it out: a device that&apos;s off or ignores ping can still own it.
            </p>
            <TableWrap>
              <thead>
                <tr>
                  <th style={th}>Address</th>
                  <th style={th}>Last used</th>
                  <th style={th}>
                    <span style={s.srOnly}>Check</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {free.map((c) => (
                  <tr key={c.ip}>
                    <td style={{ ...td, ...mono }}>{c.ip}</td>
                    <td style={{ ...td, fontSize: "0.86rem" }}>{c.state === "stale" ? `${timeAgo(c.lastSeenAt, now)}${c.device ? ` by ${displayName(c.device)}` : ""}` : <span style={s.small}>Never seen</span>}</td>
                    <td style={td}>
                      <CheckFree ip={c.ip} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </TableWrap>
          </>
        ) : (
          <Empty title="No free addresses">Every address has been in use in the last {IN_USE_DAYS} days.</Empty>
        )}
      </Panel>
    </Page>
  );
}
