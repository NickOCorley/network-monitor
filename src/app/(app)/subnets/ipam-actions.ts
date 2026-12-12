"use server";

import { requireUser } from "@/lib/auth";
import { isIPv4 } from "@/lib/net";
import { readArpTable } from "@/poller/arp";
import { probe } from "@/poller/probe";
import type { FormState } from "../actions";

/**
 * Whether an address looks free right now: no answer to ping or the TCP fallback ports, and not in
 * the monitor's ARP table (a host that drops everything still answers ARP on the local subnet).
 */
export async function checkAddressFree(ip: string): Promise<FormState> {
  await requireUser();
  if (!isIPv4(ip)) return { error: "Not an IPv4 address." };
  const r = await probe(ip, { tcp: true });
  if (r.up) return { error: `${ip} is in use: it answered ${r.via === "icmp" ? "ping" : "on a TCP port"}${r.latencyMs !== null ? ` in ${Math.max(1, Math.round(r.latencyMs))} ms` : ""}.` };
  const mac = (await readArpTable()).get(ip);
  if (mac) return { error: `${ip} is in use: ${mac} answers ARP for it, though it ignores ping.` };
  return { ok: `${ip} looks free: no answer to ping or common ports.` };
}
