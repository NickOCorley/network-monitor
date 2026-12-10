/**
 * The one place devices are created and enriched. Every source (subnet scan, AD, UniFi, SNMP)
 * reports what it knows through `upsertDevice`, which merges it into the device keyed by IP and
 * writes "new device" / "changed" events.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { devices, events, subnets, type Device, type DeviceKind, type DeviceSource } from "@/db/schema";
import { cidrContains, normalizeMac, parseCidr, vendorFromMac } from "@/lib/net";

export function displayName(d: Pick<Device, "name" | "hostname" | "sysName" | "ip">): string {
  return d.name || d.hostname?.split(".")[0] || d.sysName || d.ip;
}

export async function logEvent(e: { deviceId?: number | null; label: string; type: (typeof events.$inferInsert)["type"]; severity?: (typeof events.$inferInsert)["severity"]; message: string }) {
  await db()
    .insert(events)
    .values({ deviceId: e.deviceId ?? null, label: e.label, type: e.type, severity: e.severity ?? "info", message: e.message });
}

/** Best guess at what a device is, from whatever we know. Earlier rules win. */
export function inferKind(d: { mac?: string | null; sysDescr?: string | null; os?: string | null; model?: string | null; vendor?: string | null; unifiKind?: string | null }): DeviceKind | null {
  if (d.unifiKind && d.unifiKind !== "unknown") return d.unifiKind as DeviceKind;
  const descr = `${d.sysDescr ?? ""} ${d.model ?? ""}`.toLowerCase();
  const os = (d.os ?? "").toLowerCase();
  const vendor = (d.vendor ?? vendorFromMac(d.mac) ?? "").toLowerCase();
  const virtual = /hyper-v|vmware|virtualbox|qemu|xen/.test(vendor);

  if (/sophos|sfos|fortigate|pfsense|opnsense|firewall|asa\b/.test(descr)) return "firewall";
  if (/uap|u6-|u7-|access point/.test(descr)) return "ap";
  if (/switch|procurve|aruba|catalyst|cisco ios|nx-os|junos|netgear|tp-link|jetstream|dell.*networking|powerconnect|edgeswitch|usw|routeros/.test(descr)) {
    return /router|routeros/.test(descr) && !/switch/.test(descr) ? "router" : "switch";
  }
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
 * Best guess from the vendor alone, for devices nothing else describes. Only vendors that make one
 * kind of thing: Dell, HP, Lenovo, Intel, Apple and Samsung could be anything, so they return null.
 */
const VENDOR_KINDS: [RegExp, DeviceKind][] = [
  [/sophos|fortinet|palo alto|sonicwall|watchguard|check point|barracuda|netgate/, "firewall"],
  [/synology|qnap|netapp|nimble|pure storage|buffalo|western digital|seagate|drobo|asustor|terramaster/, "storage"],
  [/brother|lexmark|kyocera|ricoh|xerox|epson|canon|zebra|konica|sharp|toshiba tec|oki data/, "printer"],
  [/polycom|yealink|grandstream|snom|avaya|mitel|cisco spa|fanvil|poly\b/, "phone"],
  [/cisco|aruba|juniper|netgear|tp-link|tplink|d-link|mikrotik|ruckus|extreme networks|allied telesis|zyxel|edgecore|brocade|arista|meraki/, "switch"],
  [/espressif|tuya|shelly|sonoff|itead|raspberry pi|hikvision|dahua|axis communications|amcrest|reolink|ring\b|nest labs|google|amazon|sonos|roku|philips lighting|signify|lutron|ecobee|wyze|particle|arduino|texas instruments|silicon labs|nordic semi/, "iot"],
  [/american power conversion|apc\b|schneider|eaton|cyberpower|vertiv|liebert|tripp lite/, "iot"],
];

function kindFromVendor(vendor: string): DeviceKind | null {
  if (!vendor) return null;
  for (const [re, kind] of VENDOR_KINDS) if (re.test(vendor)) return kind;
  return null;
}

let subnetCache: { at: number; list: { id: number; cidr: ReturnType<typeof parseCidr> }[] } | null = null;

export async function subnetFor(ip: string): Promise<number | null> {
  if (!subnetCache || Date.now() - subnetCache.at > 30_000) {
    const rows = await db().select({ id: subnets.id, cidr: subnets.cidr }).from(subnets);
    subnetCache = { at: Date.now(), list: rows.map((r) => ({ id: r.id, cidr: parseCidr(r.cidr) })) };
  }
  // Most specific match wins.
  let best: { id: number; prefix: number } | null = null;
  for (const s of subnetCache.list) {
    if (s.cidr && cidrContains(s.cidr, ip) && (!best || s.cidr.prefix > best.prefix)) best = { id: s.id, prefix: s.cidr.prefix };
  }
  return best?.id ?? null;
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
    const inserted = await db()
      .insert(devices)
      .values({
        ...merged,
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
  const mac = (update.mac as string | undefined) ?? existing.mac;
  if (!existing.vendor && !update.vendor) {
    const v = vendorFromMac(mac);
    if (v) update.vendor = v;
  }
  if (!existing.kindLocked) {
    const kind = inferKind({
      mac,
      sysDescr: (update.sysDescr as string | undefined) ?? existing.sysDescr,
      os: (update.os as string | undefined) ?? existing.os,
      model: (update.model as string | undefined) ?? existing.model,
      vendor: (update.vendor as string | undefined) ?? existing.vendor,
      unifiKind,
    });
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
};
