/**
 * The kernel's ARP table (Linux /proc/net/arp): MACs of hosts on the same subnet as the server,
 * learned when they're pinged. Only useful when the container shares the VM's network
 * (compose.lan.yaml); behind Docker's NAT it only ever lists the Docker gateway.
 */
import { readFile } from "node:fs/promises";
import { normalizeMac } from "@/lib/net";

export async function readArpTable(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let text: string;
  try {
    text = await readFile("/proc/net/arp", "utf8");
  } catch {
    return out; // Not Linux (development on Windows/macOS).
  }
  // IP address  HW type  Flags  HW address  Mask  Device
  for (const line of text.split("\n").slice(1)) {
    const [ip, , flags, hw] = line.trim().split(/\s+/);
    if (!ip || !hw || !(Number(flags) & 0x2)) continue; // 0x2 = complete entry
    const mac = normalizeMac(hw);
    if (mac) out.set(ip, mac);
  }
  return out;
}
