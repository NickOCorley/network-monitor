/**
 * The server's ARP table: MACs of hosts on the same subnet as the server, learned when they're
 * pinged. On Linux it's the kernel's /proc/net/arp, which is only useful when the container shares
 * the VM's network (compose.lan.yaml); behind Docker's NAT it only ever lists the Docker gateway.
 * On Windows (a native install, always on the server's own network) it's `arp -a`.
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { normalizeMac, parseWindowsArp } from "@/lib/net";

export async function readArpTable(): Promise<Map<string, string>> {
  if (process.platform === "win32") return readWindowsArp();
  const out = new Map<string, string>();
  let text: string;
  try {
    text = await readFile("/proc/net/arp", "utf8");
  } catch {
    return out; // Not Linux (development on macOS).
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

function readWindowsArp(): Promise<Map<string, string>> {
  return new Promise((resolve) => {
    execFile("arp", ["-a"], { timeout: 10_000, windowsHide: true }, (error, stdout) => resolve(error && !stdout ? new Map() : parseWindowsArp(String(stdout))));
  });
}
