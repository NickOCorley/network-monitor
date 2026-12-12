/**
 * IP address management: which MAC answered for which IP, and conflicts.
 *
 * Every source that sees IP↔MAC pairs (router and firewall ARP tables over SNMP, the monitor's own
 * ARP table, UniFi clients, NetBIOS) reports them here. They're kept as history, one row per pairing
 * per source.
 *
 * A conflict is one source seeing an address flip between MACs and back (A → B → A) within two
 * hours: two machines are answering for it. A single change (A → B) is a replacement or a new DHCP
 * lease, not a conflict. Different sources disagreeing isn't either: a router's ARP cache can lag
 * for hours. The flip order is kept in memory; after a restart, detection starts over, and open
 * conflicts still resolve once no flip has been seen for two hours.
 */
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { addressHistory, devices, ipConflicts } from "@/db/schema";
import { isIPv4, normalizeMac, vendorFromMac } from "@/lib/net";
import { displayName, logEvent } from "./inventory";

const WINDOW_MS = 2 * 60 * 60_000;

export type Sighting = { ip: string; mac: string | null | undefined };

/** Unicast, not all zeros. Multicast and broadcast MACs aren't a host. */
function hostMac(mac: string): boolean {
  if (mac === "00:00:00:00:00:00") return false;
  return (parseInt(mac.slice(0, 2), 16) & 1) === 0;
}

/** Recent MACs per "source|ip", oldest first, each with when it was last seen, for spotting flips. */
const recent = new Map<string, { mac: string; at: number }[]>();

/** A → B → A anywhere in the sequence. */
function flips(seq: { mac: string }[]): boolean {
  for (let i = 2; i < seq.length; i++) if (seq[i]!.mac === seq[i - 2]!.mac && seq[i]!.mac !== seq[i - 1]!.mac) return true;
  return false;
}

/** "the ARP table on CORE-FW", "UniFi". */
export async function sourceLabel(source: string): Promise<string> {
  const m = /^arp:(\d+)$/.exec(source);
  if (m) {
    const [d] = await db().select().from(devices).where(eq(devices.id, Number(m[1])));
    return d ? `the ARP table on ${displayName(d)}` : "a router's ARP table";
  }
  return source === "local" ? "the monitor's ARP table" : source === "unifi" ? "UniFi" : source === "netbios" ? "NetBIOS" : source;
}

const macText = (mac: string) => {
  const v = vendorFromMac(mac);
  return v ? `${mac} (${v})` : mac;
};

/** Saves what one source saw, then opens or closes conflicts for it. Returns how many pairs were kept. */
export async function recordSightings(source: string, pairs: Sighting[], now = new Date()): Promise<number> {
  const seen = new Map<string, string>();
  for (const p of pairs) {
    const mac = normalizeMac(p.mac);
    if (!mac || !isIPv4(p.ip) || !hostMac(mac)) continue;
    seen.set(p.ip, mac);
  }
  const rows = [...seen].map(([ip, mac]) => ({ ip, mac, source, firstSeenAt: now, lastSeenAt: now }));
  for (let i = 0; i < rows.length; i += 500) {
    await db()
      .insert(addressHistory)
      .values(rows.slice(i, i + 500))
      .onConflictDoUpdate({ target: [addressHistory.ip, addressHistory.mac, addressHistory.source], set: { lastSeenAt: now } });
  }

  const t = now.getTime();
  const flipping: { ip: string; macs: string[] }[] = [];
  for (const [ip, mac] of seen) {
    const key = `${source}|${ip}`;
    const seq = (recent.get(key) ?? []).filter((e) => t - e.at < WINDOW_MS);
    // The same MAC again only moves its time on, so a long-standing owner stays in the window.
    const last = seq.at(-1);
    if (last?.mac === mac) last.at = t;
    else seq.push({ mac, at: t });
    recent.set(key, seq.slice(-8));
    if (flips(seq)) flipping.push({ ip, macs: [...new Set(seq.map((e) => e.mac))] });
  }

  if (flipping.length) await openConflicts(source, flipping, now);
  await closeConflicts(source, now);
  return rows.length;
}

async function deviceAt(ip: string) {
  const [d] = await db().select().from(devices).where(eq(devices.ip, ip));
  return d ?? null;
}

async function openConflicts(source: string, list: { ip: string; macs: string[] }[], now: Date) {
  const open = await db()
    .select()
    .from(ipConflicts)
    .where(and(isNull(ipConflicts.resolvedAt), inArray(ipConflicts.ip, list.map((c) => c.ip))));
  for (const c of list) {
    const existing = open.find((o) => o.ip === c.ip);
    if (existing) {
      await db()
        .update(ipConflicts)
        .set({ lastSeenAt: now, macs: [...new Set([...existing.macs, ...c.macs])] })
        .where(eq(ipConflicts.id, existing.id));
      continue;
    }
    await db().insert(ipConflicts).values({ ip: c.ip, macs: c.macs, source, detectedAt: now, lastSeenAt: now });
    const d = await deviceAt(c.ip);
    await logEvent({
      deviceId: d?.id ?? null,
      label: d ? displayName(d) : c.ip,
      type: "address",
      severity: "bad",
      message: `IP address conflict on ${c.ip}: ${c.macs.map(macText).join(" and ")} both answer (seen in ${await sourceLabel(source)})`,
      href: d ? `/devices/${d.id}#addresses` : `/subnets?q=${encodeURIComponent(c.ip)}`,
    });
  }
}

/** Conflicts this source opened that haven't flipped for two hours are over. */
async function closeConflicts(source: string, now: Date) {
  const done = await db()
    .update(ipConflicts)
    .set({ resolvedAt: now })
    .where(and(eq(ipConflicts.source, source), isNull(ipConflicts.resolvedAt), lt(ipConflicts.lastSeenAt, new Date(now.getTime() - WINDOW_MS))))
    .returning();
  for (const c of done) {
    const [latest] = await db()
      .select({ mac: addressHistory.mac })
      .from(addressHistory)
      .where(and(eq(addressHistory.ip, c.ip), eq(addressHistory.source, source)))
      .orderBy(sql`${addressHistory.lastSeenAt} desc`)
      .limit(1);
    const d = await deviceAt(c.ip);
    await logEvent({
      deviceId: d?.id ?? null,
      label: d ? displayName(d) : c.ip,
      type: "address",
      severity: "ok",
      message: `IP address conflict on ${c.ip} is over${latest ? `: only ${macText(latest.mac)} answers now` : ""}`,
      href: d ? `/devices/${d.id}#addresses` : `/subnets?q=${encodeURIComponent(c.ip)}`,
    });
  }
}

/** History older than a year goes. */
export async function pruneAddressHistory() {
  const yearAgo = new Date(Date.now() - 365 * 86_400_000);
  await db().delete(addressHistory).where(lt(addressHistory.lastSeenAt, yearAgo));
  await db().delete(ipConflicts).where(lt(ipConflicts.lastSeenAt, yearAgo));
}

/** For tests: forget the flip sequences. */
export function resetAddressMemory() {
  recent.clear();
}
