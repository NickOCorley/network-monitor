/** IPv4, CIDR and MAC helpers. Pure functions, safe on client and server. */

export function ipToInt(ip: string): number | null {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}

export function intToIp(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

export function isIPv4(ip: string): boolean {
  return ipToInt(ip) !== null;
}

export type Cidr = { network: number; prefix: number; size: number; text: string };

/** Parses "10.0.1.0/24" (host bits are cleared: "10.0.1.7/24" → 10.0.1.0/24). A bare IP is a /32. */
export function parseCidr(input: string): Cidr | null {
  const [ipPart, prefixPart] = input.trim().split("/");
  const ip = ipToInt(ipPart ?? "");
  if (ip === null) return null;
  const prefix = prefixPart === undefined ? 32 : Number(prefixPart);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null;
  const size = 2 ** (32 - prefix);
  const network = Math.floor(ip / size) * size;
  return { network, prefix, size, text: `${intToIp(network)}/${prefix}` };
}

/** Usable host addresses (skips network + broadcast for /30 and larger). */
export function cidrHosts(c: Cidr): string[] {
  if (c.prefix >= 31) return Array.from({ length: c.size }, (_, i) => intToIp(c.network + i));
  return Array.from({ length: c.size - 2 }, (_, i) => intToIp(c.network + i + 1));
}

export function cidrContains(c: Cidr, ip: string): boolean {
  const n = ipToInt(ip);
  return n !== null && n >= c.network && n < c.network + c.size;
}

/** Sort key so 10.0.0.9 comes before 10.0.0.10. */
export function ipSortKey(ip: string): number {
  return ipToInt(ip) ?? Number.MAX_SAFE_INTEGER;
}

/** Normalizes any MAC spelling (aa-bb-cc…, aabb.ccdd.eeff, Buffer hex) to "aa:bb:cc:dd:ee:ff". */
export function normalizeMac(input: string | null | undefined): string | null {
  if (!input) return null;
  const hex = input.toLowerCase().replace(/[^0-9a-f]/g, "");
  if (hex.length !== 12 || hex === "000000000000" || hex === "ffffffffffff") return null;
  return hex.match(/../g)!.join(":");
}

/**
 * Windows `arp -a` output → IP → MAC. Lines look like "  10.5.10.1   98-b7-85-22-e1-9d   dynamic"
 * (the type word is translated on non-English Windows, so it isn't checked). Multicast and
 * broadcast entries are left out.
 */
export function parseWindowsArp(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-f]{2}(?:-[0-9a-f]{2}){5})\b/i.exec(line);
    if (!m) continue;
    const mac = normalizeMac(m[2]);
    // The low bit of the first byte marks a group (multicast) address.
    if (!mac || parseInt(mac.slice(0, 2), 16) & 1) continue;
    out.set(m[1]!, mac);
  }
  return out;
}

export function macFromBytes(buf: Buffer | Uint8Array | number[]): string | null {
  const bytes = Array.from(buf);
  if (bytes.length !== 6) return null;
  return normalizeMac(bytes.map((b) => b.toString(16).padStart(2, "0")).join(""));
}

/**
 * Curated vendor names for common prefixes. These win over the IEEE registry because they say more
 * (IEEE lists 00:15:5D as "Microsoft Corporation"; this list says Hyper-V, which marks the device as a VM).
 */
const OUI: Record<string, string> = {
  "00155d": "Microsoft Hyper-V",
  "000c29": "VMware",
  "005056": "VMware",
  "000569": "VMware",
  "080027": "VirtualBox",
  "525400": "QEMU/KVM",
  "00163e": "Xen",
  "bc2411": "Proxmox VM",
  "245a4c": "Ubiquiti",
  "7483c2": "Ubiquiti",
  "fcecda": "Ubiquiti",
  "f09fc2": "Ubiquiti",
  "788a20": "Ubiquiti",
  "802aa8": "Ubiquiti",
  "b4fbe4": "Ubiquiti",
  "e063da": "Ubiquiti",
  "68d79a": "Ubiquiti",
  "18e829": "Ubiquiti",
  "001a8c": "Sophos",
  "00000c": "Cisco",
  "001132": "Synology",
  "001b21": "Intel",
  "00e04c": "Realtek",
  "b827eb": "Raspberry Pi",
  "dca632": "Raspberry Pi",
  "e45f01": "Raspberry Pi",
};

/** Shown instead of a vendor for randomized MACs (phones, laptops with Wi-Fi privacy on). */
export const PRIVATE_MAC = "Private (randomized) MAC";

/** The IEEE registry, loaded on the server by src/lib/oui.ts. Keys are 6, 7 or 9 hex digits. */
type OuiRegistry = Map<string, string>;
const registry = () => (globalThis as unknown as { __nmOui?: OuiRegistry }).__nmOui;

/**
 * Vendor from the MAC's OUI: the curated list, then the full IEEE registry when it has been
 * downloaded (most specific assignment first: MA-S, MA-M, MA-L). Unknown prefixes return null.
 */
export function vendorFromMac(mac: string | null | undefined): string | null {
  const m = normalizeMac(mac);
  if (!m) return null;
  const hex = m.replace(/:/g, "");
  const curated = OUI[hex.slice(0, 6)];
  if (curated) return curated;
  const reg = registry();
  const hit = reg?.get(hex.slice(0, 9)) ?? reg?.get(hex.slice(0, 7)) ?? reg?.get(hex.slice(0, 6));
  if (hit) return hit;
  // Second-lowest bit of the first byte set = locally administered, usually a randomized MAC.
  if (parseInt(hex.slice(0, 2), 16) & 0x02) return PRIVATE_MAC;
  return null;
}

/** Runs `fn` over `items` with at most `limit` in flight. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  });
  await Promise.all(workers);
  return out;
}
