/**
 * The one place devices are created and enriched. Every source (subnet scan, AD, UniFi, SNMP)
 * reports what it knows through `upsertDevice`, which merges it into the device keyed by IP and
 * writes "new device" / "changed" events.
 */
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { devices, events, interfaces, subnets, type Device, type DeviceKind, type DeviceSource } from "@/db/schema";
import { monitoringFor } from "@/lib/monitoring";
import { cidrContains, normalizeMac, parseCidr, vendorFromMac } from "@/lib/net";

export function displayName(d: Pick<Device, "name" | "hostname" | "sysName" | "ip">): string {
  return d.name || d.hostname?.split(".")[0] || d.sysName || d.ip;
}

export async function logEvent(e: {
  deviceId?: number | null;
  label: string;
  type: (typeof events.$inferInsert)["type"];
  severity?: (typeof events.$inferInsert)["severity"];
  message: string;
  /** Extra lines, shown folded in the portal and included in notifications. */
  detail?: string | null;
  /** Portal path with more about it. */
  href?: string | null;
}) {
  await db()
    .insert(events)
    .values({ deviceId: e.deviceId ?? null, label: e.label, type: e.type, severity: e.severity ?? "info", message: e.message, detail: e.detail ?? null, href: e.href ?? null });
}

/** Best guess at what a device is, from whatever we know. Earlier rules win. */
/**
 * SNMP enterprise numbers (1.3.6.1.4.1.<n> in sysObjectID) of vendors that only make firewalls or
 * routers. Firewalls often report a bare "Linux ..." sysDescr, so this is the reliable signal.
 */
const ENTERPRISE_KINDS = new Map<number, DeviceKind>([
  [2604, "firewall"], // Sophos
  [21067, "firewall"], // Cyberoam (Sophos)
  [12356, "firewall"], // Fortinet
  [25461, "firewall"], // Palo Alto Networks
  [8741, "firewall"], // SonicWall
  [3097, "firewall"], // WatchGuard
  [2620, "firewall"], // Check Point
  [14988, "router"], // MikroTik
  [318, "ups"], // APC (Schneider Electric)
  [3808, "ups"], // CyberPower
  [534, "ups"], // Eaton
  [705, "ups"], // Eaton (Powerware)
  [476, "ups"], // Vertiv (Liebert)
  [850, "ups"], // Tripp Lite
]);

export function kindFromSysObjectId(oid: string | null | undefined): DeviceKind | null {
  const m = /^\.?1\.3\.6\.1\.4\.1\.(\d+)/.exec(oid ?? "");
  return m ? (ENTERPRISE_KINDS.get(Number(m[1])) ?? null) : null;
}

export function inferKind(d: { mac?: string | null; sysDescr?: string | null; sysObjectId?: string | null; os?: string | null; model?: string | null; vendor?: string | null; unifiKind?: string | null }): DeviceKind | null {
  if (d.unifiKind && d.unifiKind !== "unknown") return d.unifiKind as DeviceKind;
  const byOid = kindFromSysObjectId(d.sysObjectId);
  if (byOid) return byOid;
  const descr = `${d.sysDescr ?? ""} ${d.model ?? ""}`.toLowerCase();
  const os = (d.os ?? "").toLowerCase();
  const vendor = (d.vendor ?? vendorFromMac(d.mac) ?? "").toLowerCase();
  const virtual = /hyper-v|vmware|virtualbox|qemu|xen|proxmox/.test(vendor);

  if (/sophos|sfos|fortigate|pfsense|opnsense|firewall|asa\b/.test(descr)) return "firewall";
  if (/uap|u6-|u7-|access point/.test(descr)) return "ap";
  if (/switch|procurve|aruba|catalyst|cisco ios|nx-os|junos|netgear|tp-link|jetstream|dell.*networking|powerconnect|edgeswitch|usw|routeros/.test(descr)) {
    return /router|routeros/.test(descr) && !/switch/.test(descr) ? "router" : "switch";
  }
  if (/smart-ups|back-ups|\bups\b|powerware|ups network management/.test(descr)) return "ups";
  if (/printer|laserjet|officejet|ricoh|kyocera|xerox|brother|lexmark|canon/.test(descr)) return "printer";
  if (/synology|qnap|truenas|netapp|nimble|diskstation/.test(descr)) return "storage";
  if (/hyper-v server/.test(os)) return "hypervisor";
  if (os.includes("server") || /windows.*server/.test(descr)) return virtual ? "vm" : "server";
  if (/windows (10|11|7|8)/.test(os)) return virtual ? "vm" : "workstation";
  if (virtual) return "vm";
  if (/linux/.test(descr)) return "server";
  if (vendor.includes("ubiquiti")) return null; // could be an AP, switch or gateway: let UniFi decide
  return kindFromVendor(vendor);
}

/**
 * Best guess from the vendor alone, for devices nothing else describes. Mostly vendors that make one
 * kind of thing. PC makers (Dell, HP, Lenovo...) also build servers, but a server usually says so
 * through AD, SNMP or its OS, which are checked first; with nothing else to go on it's most likely a
 * workstation. Intel, Apple and Samsung could be anything, so they return null.
 */
const VENDOR_KINDS: [RegExp, DeviceKind][] = [
  [/sophos|fortinet|palo alto|sonicwall|watchguard|check point|barracuda|netgate/, "firewall"],
  [/synology|qnap|icp electronics|netapp|nimble|pure storage|buffalo|western digital|seagate|drobo|asustor|terramaster/, "storage"],
  [/brother|lexmark|kyocera|ricoh|xerox|epson|canon|zebra|konica|sharp|toshiba tec|oki data/, "printer"],
  [/polycom|yealink|grandstream|snom|avaya|mitel|cisco spa|fanvil|poly\b/, "phone"],
  [/cisco|aruba|juniper|netgear|tp-link|tplink|d-link|mikrotik|ruckus|extreme networks|allied telesis|zyxel|edgecore|brocade|arista|meraki/, "switch"],
  [/espressif|tuya|shelly|sonoff|itead|raspberry pi|hikvision|dahua|axis communications|amcrest|reolink|ring\b|nest labs|google|amazon|sonos|roku|philips lighting|signify|lutron|ecobee|wyze|particle|arduino|texas instruments|silicon labs|nordic semi/, "iot"],
  [/american power conversion|apc\b|schneider|eaton|cyberpower|vertiv|liebert|tripp lite/, "ups"],
  [/\bdell\b|hewlett|\bhp inc|lenovo|asustek|\bacer\b|micro-star|fujitsu client/, "workstation"],
];

function kindFromVendor(vendor: string): DeviceKind | null {
  if (!vendor) return null;
  for (const [re, kind] of VENDOR_KINDS) if (re.test(vendor)) return kind;
  return null;
}

let subnetCache: { at: number; list: { id: number; cidr: ReturnType<typeof parseCidr> }[] } | null = null;

async function loadSubnets() {
  const rows = await db().select({ id: subnets.id, cidr: subnets.cidr }).from(subnets);
  subnetCache = { at: Date.now(), list: rows.map((r) => ({ id: r.id, cidr: parseCidr(r.cidr) })) };
  return subnetCache;
}

export async function subnetFor(ip: string): Promise<number | null> {
  let cache = !subnetCache || Date.now() - subnetCache.at > 30_000 ? await loadSubnets() : subnetCache;
  const match = () => {
    // Most specific match wins.
    let best: { id: number; prefix: number } | null = null;
    for (const s of cache.list) {
      if (s.cidr && cidrContains(s.cidr, ip) && (!best || s.cidr.prefix > best.prefix)) best = { id: s.id, prefix: s.cidr.prefix };
    }
    return best?.id ?? null;
  };
  // No match from a cached list: the subnet may have just been added (its first scan starts within
  // seconds, and the portal's cache clear doesn't reach the poller's copy), so look again.
  const id = match();
  if (id !== null || Date.now() - cache.at < 2_000) return id;
  cache = await loadSubnets();
  return match();
}

export function clearSubnetCache() {
  subnetCache = null;
}

type Patch = Partial<Omit<typeof devices.$inferInsert, "id" | "ip" | "sources">> & { unifiKind?: string | null };

/**
 * Creates or enriches the device at `ip`. Fields in `fill` only fill blanks; fields in `set` always
 * overwrite (for data the source owns, like AD's OS or UniFi's firmware). Returns the device id.
 */
export async function upsertDevice(ip: string, source: DeviceSource, data: { fill?: Patch; set?: Patch; up?: boolean; latencyMs?: number | null; /** false: enrich an existing device without listing `source` on it. */ addSource?: boolean }): Promise<{ id: number; created: boolean }> {
  const now = new Date();
  const fill = { ...data.fill };
  const set = { ...data.set };
  if (fill.mac !== undefined) fill.mac = normalizeMac(fill.mac);
  if (set.mac !== undefined) set.mac = normalizeMac(set.mac);
  const unifiKind = set.unifiKind ?? fill.unifiKind ?? null;
  delete set.unifiKind;
  delete fill.unifiKind;

  const existing = (await db().select().from(devices).where(eq(devices.ip, ip)).limit(1))[0];

  if (!existing) {
    const mac = set.mac ?? fill.mac ?? null;
    const vendor = set.vendor ?? fill.vendor ?? vendorFromMac(mac);
    const merged = { ...fill, ...set, mac, vendor };
    const kind = merged.kind ?? inferKind({ ...merged, unifiKind }) ?? "unknown";
    // A hidden MAC at a new address, or a type that isn't monitored: never checked, not even once.
    const watch = await monitoringFor({ mac, kind, monitorOverride: merged.monitorOverride });
    const inserted = await db()
      .insert(devices)
      .values({
        ...merged,
        ...watch,
        ip,
        kind,
        sources: [source],
        subnetId: await subnetFor(ip),
        ...(data.up ? { status: "up" as const, lastSeenAt: now, lastCheckedAt: now, latencyMs: data.latencyMs ?? null, statusChangedAt: now } : {}),
      })
      .onConflictDoNothing({ target: devices.ip })
      .returning({ id: devices.id });
    const row = inserted[0];
    if (!row) {
      // Lost a race with another source creating the same IP: enrich instead.
      return upsertDevice(ip, source, data);
    }
    const label = merged.name || merged.hostname?.split(".")[0] || merged.sysName || ip;
    // Someone hid this MAC: it moving to another address isn't news.
    if (watch.hidden === "mac") return { id: row.id, created: true };
    await logEvent({ deviceId: row.id, label, type: "new", severity: "info", message: `New device found by ${sourceLabel[source]}: ${ip}${merged.hostname ? ` (${merged.hostname})` : ""}` });
    return { id: row.id, created: true };
  }

  const update: Partial<typeof devices.$inferInsert> = {};
  for (const [k, v] of Object.entries(fill) as [keyof Patch, unknown][]) {
    if (v === undefined || v === null || v === "") continue;
    const cur = existing[k as keyof Device];
    if (cur === null || cur === undefined || cur === "") (update as Record<string, unknown>)[k] = v;
  }
  for (const [k, v] of Object.entries(set) as [keyof Patch, unknown][]) {
    if (v === undefined) continue;
    if (existing[k as keyof Device] !== v) (update as Record<string, unknown>)[k] = v;
  }
  if (existing.subnetId === null) {
    const subnetId = await subnetFor(ip);
    if (subnetId !== null) update.subnetId = subnetId;
  }
  const mac = (update.mac as string | undefined) ?? existing.mac;
  if (!existing.vendor && !update.vendor) {
    const v = vendorFromMac(mac);
    if (v) update.vendor = v;
  }
  if (existing.kindLocked) delete update.kind;
  else if (set.kind === undefined) {
    // UniFi's own word on its gear stands between syncs: an AP's SNMP sysDescr is often a bare
    // "Linux ...", which would otherwise make it a server after every SNMP poll.
    const unifiOwned = existing.unifiId && (["ap", "switch", "router"] as DeviceKind[]).includes(existing.kind) ? existing.kind : null;
    let kind = inferKind({
      unifiKind: unifiKind ?? unifiOwned,
      mac,
      sysDescr: (update.sysDescr as string | undefined) ?? existing.sysDescr,
      sysObjectId: (update.sysObjectId as string | undefined) ?? existing.sysObjectId,
      os: (update.os as string | undefined) ?? existing.os,
      model: (update.model as string | undefined) ?? existing.model,
      vendor: (update.vendor as string | undefined) ?? existing.vendor,
    });
    // A Hyper-V host's word (this is a VM / a host) isn't undone by a generic guess from AD or SNMP.
    if ((existing.kind === "vm" || existing.kind === "hypervisor") && (kind === "server" || kind === "workstation")) kind = null;
    if (kind && kind !== existing.kind) update.kind = kind;
  }
  if (existing.mac && update.mac && existing.mac !== update.mac) {
    await logEvent({ deviceId: existing.id, label: displayName(existing), type: "changed", severity: "warn", message: `MAC address changed from ${existing.mac} to ${update.mac} (reported by ${sourceLabel[source]})` });
  }

  const hasSource = existing.sources.includes(source) || data.addSource === false;
  if (Object.keys(update).length === 0 && hasSource) return { id: existing.id, created: false };
  await db()
    .update(devices)
    .set({ ...update, ...(hasSource ? {} : { sources: sql`array_append(${devices.sources}, ${source})` }) })
    .where(eq(devices.id, existing.id));
  return { id: existing.id, created: false };
}

export async function removeSource(id: number, source: DeviceSource) {
  await db()
    .update(devices)
    .set({ sources: sql`array_remove(${devices.sources}, ${source})` })
    .where(and(eq(devices.id, id)));
}

export const sourceLabel: Record<DeviceSource, string> = {
  scan: "subnet scan",
  manual: "manual entry",
  ad: "Active Directory",
  unifi: "UniFi",
  snmp: "SNMP",
  hyperv: "a Hyper-V host",
};

/* ------------------------------------------------------------------ */
/* One box, several addresses                                           */
/* ------------------------------------------------------------------ */

/** Which row of a merged group is the device: a person-given name, then a DNS name, then one that already holds the others. */
function primaryRank(d: Device, holders: Set<number>): number {
  return (d.name ? 0 : 4) + (d.hostname?.includes(".") ? 0 : 2) + (holders.has(d.id) ? 0 : 1);
}

/**
 * Merges the devices at `ips` into one: the addresses a device reports as its own (SNMP ipAddrTable).
 * Addresses a person separated stay separate. Returns how many rows were newly merged.
 */
export async function mergeAddresses(ips: string[]): Promise<number> {
  const wanted = [...new Set(ips)].filter((ip) => !ip.startsWith("127.") && ip !== "0.0.0.0");
  if (wanted.length < 2) return 0;
  const rows = (await db().select().from(devices).where(inArray(devices.ip, wanted))).filter((d) => !d.noMerge);
  if (rows.length < 2) return 0;
  const holders = new Set(rows.map((d) => d.mergedIntoId).filter((id): id is number => id !== null));
  const primary = [...rows].sort((a, b) => primaryRank(a, holders) - primaryRank(b, holders) || a.id - b.id)[0]!;
  const joining = rows.filter((d) => d.id !== primary.id && d.mergedIntoId !== primary.id);
  if (!joining.length && primary.mergedIntoId === null) return 0;

  const ids = joining.map((d) => d.id);
  if (primary.mergedIntoId !== null) await db().update(devices).set({ mergedIntoId: null }).where(eq(devices.id, primary.id));
  if (ids.length) {
    await db().update(devices).set({ mergedIntoId: primary.id }).where(inArray(devices.id, ids));
    // Anything already merged into a joining row, and anything plugged into one, now points at the primary.
    await db().update(devices).set({ mergedIntoId: primary.id }).where(inArray(devices.mergedIntoId, ids));
    await db().update(devices).set({ uplinkDeviceId: primary.id }).where(inArray(devices.uplinkDeviceId, ids));
    // Their SNMP interface rows duplicate the primary's.
    await db().delete(interfaces).where(inArray(interfaces.deviceId, ids));
    await logEvent({
      deviceId: primary.id,
      label: displayName(primary),
      type: "changed",
      message: `${joining.map((d) => d.ip).join(", ")} merged into ${displayName(primary)} (${primary.ip}): the device reports ${joining.length === 1 ? "it" : "them"} as its own addresses`,
    });
  }
  return ids.length;
}

/** After deletes: addresses whose device is gone stand on their own again. */
export async function releaseOrphanAddresses() {
  await db()
    .update(devices)
    .set({ mergedIntoId: null })
    .where(and(isNotNull(devices.mergedIntoId), sql`${devices.mergedIntoId} not in (select id from ${devices})`));
}
