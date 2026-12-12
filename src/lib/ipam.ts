/**
 * IPAM queries for the portal: how full each subnet is, what each address is doing, and the IP/MAC
 * history for a lookup or a device. Server only.
 */
import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { addressHistory, devices, ipConflicts, type Device, type IpConflict } from "@/db/schema";
import { intToIp, ipSortKey, isIPv4, normalizeMac, parseCidr, type Cidr } from "@/lib/net";

/** An address counts as in use when something answered from it in this many days. */
export const IN_USE_DAYS = 30;
const IN_USE = sql.raw(`interval '${IN_USE_DAYS} days'`);

/** Addresses in use per subnet: devices seen lately (or added by hand) plus anything in an ARP table lately. */
export async function subnetUsage(): Promise<Map<number, number>> {
  const rows = (await db().execute(sql`
    select s.id, count(distinct u.ip)::int as used
    from subnets s
    join (
      select ip from devices where last_seen_at > now() - ${IN_USE} or 'manual' = any(sources)
      union
      select ip from address_history where last_seen_at > now() - ${IN_USE}
    ) u on u.ip::inet << s.cidr::inet
    group by s.id
  `)) as unknown as { id: number; used: number }[];
  return new Map(rows.map((r) => [Number(r.id), Number(r.used)]));
}

/** Host addresses in a subnet (network and broadcast excluded from /30 up). */
export const usableSize = (c: Cidr) => (c.prefix >= 31 ? c.size : c.size - 2);

export type AddressState = "up" | "down" | "seen" | "stale" | "free" | "reserved";

export type AddressCell = {
  ip: string;
  state: AddressState;
  device: Pick<Device, "id" | "name" | "hostname" | "sysName" | "ip" | "kind" | "status"> | null;
  /** The device page for this address: its own, or the device it's another interface of. */
  href: string | null;
  mac: string | null;
  lastSeenAt: Date | null;
  conflict: boolean;
};

/**
 * Every address in a subnet with what's known about it. "seen" means an ARP table had it but no
 * device answers a scan from it; "stale" means it was in use but nothing has answered for 30 days.
 */
export async function subnetAddresses(cidr: string, limit = 4096): Promise<{ cells: AddressCell[]; conflicts: IpConflict[]; truncated: boolean }> {
  const c = parseCidr(cidr)!;
  const inSubnet = sql`${devices.ip}::inet << ${c.text}::inet`;
  const devs = await db()
    .select({ id: devices.id, name: devices.name, hostname: devices.hostname, sysName: devices.sysName, ip: devices.ip, kind: devices.kind, status: devices.status, mac: devices.mac, lastSeenAt: devices.lastSeenAt, sources: devices.sources, mergedIntoId: devices.mergedIntoId })
    .from(devices)
    .where(inSubnet);
  const hist = (await db().execute(sql`
    select distinct on (ip) ip, mac, last_seen_at
    from address_history
    where ip::inet << ${c.text}::inet
    order by ip, last_seen_at desc
  `)) as unknown as { ip: string; mac: string; last_seen_at: string }[];
  const conflicts = await db()
    .select()
    .from(ipConflicts)
    .where(and(isNull(ipConflicts.resolvedAt), sql`${ipConflicts.ip}::inet << ${c.text}::inet`));

  // An address merged into another device (a firewall's VLAN interface) is that device's.
  const ownerIds = [...new Set(devs.map((d) => d.mergedIntoId).filter((x): x is number => x !== null))];
  const owners = new Map(
    (ownerIds.length ? await db().select({ id: devices.id, name: devices.name, hostname: devices.hostname, sysName: devices.sysName, ip: devices.ip, kind: devices.kind, status: devices.status }).from(devices).where(inArray(devices.id, ownerIds)) : []).map((o) => [o.id, o]),
  );
  const byIp = new Map(devs.map((d) => [d.ip, d]));
  const histByIp = new Map(hist.map((h) => [h.ip, h]));
  const conflictIps = new Set(conflicts.map((x) => x.ip));
  const cutoff = Date.now() - IN_USE_DAYS * 86_400_000;

  const cells: AddressCell[] = [];
  const count = Math.min(c.size, limit);
  for (let i = 0; i < count; i++) {
    const ip = intToIp(c.network + i);
    const reserved = c.prefix < 31 && (i === 0 || i === c.size - 1);
    const own = byIp.get(ip);
    const owner = own?.mergedIntoId ? owners.get(own.mergedIntoId) : undefined;
    const d = own ? { ...own, ...(owner ? { status: owner.status } : {}) } : undefined;
    const h = histByIp.get(ip);
    const arpAt = h ? new Date(h.last_seen_at) : null;
    const lastSeenAt = [d?.lastSeenAt ?? null, arpAt].filter((x): x is Date => x !== null).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
    const recent = lastSeenAt !== null && lastSeenAt.getTime() > cutoff;
    let state: AddressState;
    if (reserved) state = "reserved";
    else if (d && d.status === "up") state = "up";
    else if (d && (recent || d.sources.includes("manual"))) state = "down";
    else if (recent) state = "seen";
    else if (d || h) state = "stale";
    else state = "free";
    cells.push({ ip, state, device: owner ?? d ?? null, href: d ? `/devices/${d.mergedIntoId ?? d.id}` : null, mac: h?.mac ?? d?.mac ?? null, lastSeenAt, conflict: conflictIps.has(ip) });
  }
  return { cells, conflicts, truncated: c.size > limit };
}

export type HistoryRow = { ip: string; mac: string; firstSeenAt: Date; lastSeenAt: Date; sources: string[] };

/** History for an IP (which MACs it had) or a MAC (which IPs it had), newest first. */
export async function addressLookup(query: string): Promise<{ kind: "ip" | "mac"; value: string; rows: HistoryRow[] } | null> {
  const q = query.trim();
  const mac = normalizeMac(q);
  const kind = isIPv4(q) ? "ip" : mac ? "mac" : null;
  if (!kind) return null;
  const value = kind === "ip" ? q : mac!;
  const rows = await db()
    .select({
      ip: addressHistory.ip,
      mac: addressHistory.mac,
      firstSeenAt: sql<Date>`min(${addressHistory.firstSeenAt})`.mapWith((v) => new Date(v)),
      lastSeenAt: sql<Date>`max(${addressHistory.lastSeenAt})`.mapWith((v) => new Date(v)),
      sources: sql<string[]>`array_agg(distinct ${addressHistory.source})`,
    })
    .from(addressHistory)
    .where(kind === "ip" ? eq(addressHistory.ip, value) : eq(addressHistory.mac, value))
    .groupBy(addressHistory.ip, addressHistory.mac)
    .orderBy(sql`max(${addressHistory.lastSeenAt}) desc`);
  return { kind, value, rows };
}

/** For a device's page: the MACs its address has had, and the other addresses its MAC has had. */
export async function deviceAddressHistory(d: Pick<Device, "ip" | "mac">): Promise<{ macsOnIp: HistoryRow[]; ipsOfMac: HistoryRow[]; conflict: IpConflict | null }> {
  const macsOnIp = (await addressLookup(d.ip))?.rows ?? [];
  const ipsOfMac = d.mac ? ((await addressLookup(d.mac))?.rows ?? []).filter((r) => r.ip !== d.ip) : [];
  const [conflict] = await db()
    .select()
    .from(ipConflicts)
    .where(and(eq(ipConflicts.ip, d.ip), isNull(ipConflicts.resolvedAt)));
  return { macsOnIp, ipsOfMac, conflict: conflict ?? null };
}

/** Readable names for history sources; ARP sources name their router. */
export async function sourceNames(sources: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(sources.map((s) => /^arp:(\d+)$/.exec(s)?.[1]).filter(Boolean).map(Number))];
  const names = ids.length ? await db().select({ id: devices.id, name: devices.name, hostname: devices.hostname, sysName: devices.sysName, ip: devices.ip }).from(devices).where(inArray(devices.id, ids)) : [];
  const label = (d: (typeof names)[number]) => d.name || d.hostname?.split(".")[0] || d.sysName || d.ip;
  return new Map(
    sources.map((s) => {
      const id = /^arp:(\d+)$/.exec(s)?.[1];
      const d = id ? names.find((n) => n.id === Number(id)) : undefined;
      return [s, id ? `ARP on ${d ? label(d) : "a router"}` : s === "local" ? "Monitor's ARP" : s === "unifi" ? "UniFi" : s === "netbios" ? "NetBIOS" : s];
    }),
  );
}

/** The first free addresses (never seen), then ones nothing has answered from for 30 days. */
export function freeAddresses(cells: AddressCell[], n = 12): AddressCell[] {
  const free = cells.filter((x) => x.state === "free");
  const stale = cells.filter((x) => x.state === "stale").sort((a, b) => (a.lastSeenAt?.getTime() ?? 0) - (b.lastSeenAt?.getTime() ?? 0));
  return [...free, ...stale].slice(0, n).sort((a, b) => ipSortKey(a.ip) - ipSortKey(b.ip));
}

