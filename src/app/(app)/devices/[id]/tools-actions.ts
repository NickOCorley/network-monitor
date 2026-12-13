"use server";

/**
 * Quick tools on a device's page: ping, trace route, port test and Wake-on-LAN. Each works on the
 * device's own address (never an address typed in), and returns lines to show.
 */
import { execFile } from "node:child_process";
import dgram from "node:dgram";
import net from "node:net";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { devices, subnets } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { intToIp, isIPv4, normalizeMac, parseCidr } from "@/lib/net";
import { WELL_KNOWN_PORTS } from "@/lib/service-options";
import { hopLines, parseTracepath, parseTracert } from "@/lib/tracepath";
import { displayName } from "@/poller/inventory";
import { icmpPing } from "@/poller/probe";

export type ToolResult = { ok: boolean; title: string; lines: string[] };

async function target(id: number) {
  await requireUser();
  const [d] = await db().select().from(devices).where(eq(devices.id, id));
  if (!d || !isIPv4(d.ip)) throw new Error("That device is gone.");
  return d;
}

export async function pingTool(id: number): Promise<ToolResult> {
  const d = await target(id);
  const lines: string[] = [];
  const times: number[] = [];
  for (let i = 1; i <= 5; i++) {
    const t = await icmpPing(d.ip, 1000);
    if (t !== null) times.push(t);
    lines.push(t === null ? `${i}: no reply within 1 s` : `${i}: reply in ${t < 10 ? t.toFixed(1) : Math.round(t)} ms`);
  }
  const lost = 5 - times.length;
  const summary = times.length
    ? `${times.length} of 5 answered${lost ? ` (${lost * 20}% lost)` : ""} · min ${Math.min(...times).toFixed(1)} / avg ${(times.reduce((a, b) => a + b, 0) / times.length).toFixed(1)} / max ${Math.max(...times).toFixed(1)} ms`
    : "No replies. It may be off, or it may drop ping (Windows Firewall does by default): try a port test.";
  return { ok: times.length > 0, title: `Ping ${d.ip}`, lines: [...lines, "", summary] };
}

export async function traceTool(id: number): Promise<ToolResult> {
  const d = await target(id);
  const title = `Trace route to ${d.ip}`;
  // tracepath needs no privileges (unlike traceroute). -n: addresses only; names come from the
  // inventory. A hop that doesn't answer costs about 3 seconds, so 15 hops fit in the time limit.
  // Windows has tracert instead (-d: addresses only; -w 1000: three 1 s tries for a silent hop).
  // (Literal command names: the build traces execFile, and a computed one makes it copy the whole repository.)
  const windows = process.platform === "win32";
  const out = await new Promise<string | null>((resolve) => {
    const done = (error: Error | null, stdout: string) => resolve(error && !stdout ? null : String(stdout));
    if (windows) execFile("tracert", ["-d", "-h", "15", "-w", "1000", d.ip], { timeout: 55_000, windowsHide: true }, done);
    else execFile("tracepath", ["-n", "-m", "15", d.ip], { timeout: 55_000 }, done);
  });
  if (out === null) return { ok: false, title, lines: ["The trace didn't finish in time."] };
  const hops = windows ? parseTracert(out, d.ip) : parseTracepath(out);
  if (!hops.length) return { ok: false, title, lines: out.trim().split(/\r?\n/).slice(0, 10) };
  const ips = [...new Set(hops.map((h) => h.addr).filter((a): a is string => a !== null && isIPv4(a)))];
  const known = ips.length ? await db().select().from(devices).where(inArray(devices.ip, ips)) : [];
  const lines = hopLines(hops, new Map(known.map((k) => [k.ip, displayName(k)])));
  const reached = hops.find((h) => h.reached);
  const lastAnswer = [...hops].reverse().find((h) => h.addr);
  return {
    ok: Boolean(reached),
    title,
    lines: [
      ...lines,
      "",
      reached
        ? `Reached in ${reached.hop} hop${reached.hop === 1 ? "" : "s"}.`
        : lastAnswer
          ? `Didn't reach it. ${lastAnswer.addr} (hop ${lastAnswer.hop}) is the last that answered: look there or just past it. Routers and firewalls that don't send "time exceeded" replies also show as no reply.`
          : "Nothing answered along the way.",
    ],
  };
}

export async function portTool(id: number, port: number): Promise<ToolResult> {
  const d = await target(id);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, title: "Port test", lines: ["Enter a port from 1 to 65535."] };
  const what = WELL_KNOWN_PORTS[port] ? ` (${WELL_KNOWN_PORTS[port]})` : "";
  const t0 = performance.now();
  const r = await new Promise<"open" | "refused" | "timeout" | string>((resolve) => {
    const s = net.connect({ host: d.ip, port, timeout: 3000 });
    const done = (v: string) => {
      s.destroy();
      resolve(v);
    };
    s.once("connect", () => done("open"));
    s.once("timeout", () => done("timeout"));
    s.once("error", (e: NodeJS.ErrnoException) => done(e.code === "ECONNREFUSED" ? "refused" : (e.code ?? e.message)));
  });
  const ms = Math.round(performance.now() - t0);
  const line =
    r === "open"
      ? `Port ${port}${what} is open: connected in ${ms} ms.`
      : r === "refused"
        ? `Port ${port}${what} is closed: ${d.ip} answered, but nothing is listening.`
        : r === "timeout"
          ? `Port ${port}${what} didn't answer in 3 seconds: a firewall is dropping it, or the device is off.`
          : `Port ${port}${what}: ${r}.`;
  return { ok: r === "open", title: `Port ${port} on ${d.ip}`, lines: [line] };
}

/**
 * Wake-on-LAN: the magic packet (6 × FF, then the MAC 16 times) to UDP 9, as a broadcast on the
 * device's subnet and to 255.255.255.255. It only gets there when the monitor is on that subnet
 * (the LAN network mode) or the router forwards directed broadcasts.
 */
export async function wakeTool(id: number): Promise<ToolResult> {
  const d = await target(id);
  const mac = normalizeMac(d.mac);
  if (!mac) return { ok: false, title: "Wake-on-LAN", lines: ["The device's MAC address isn't known, so there's nothing to wake."] };
  const hex = Buffer.from(mac.replace(/:/g, ""), "hex");
  const packet = Buffer.concat([Buffer.alloc(6, 0xff), ...Array.from({ length: 16 }, () => hex)]);
  const [sn] = d.subnetId ? await db().select().from(subnets).where(eq(subnets.id, d.subnetId)) : [];
  const c = sn ? parseCidr(sn.cidr) : null;
  const targets = [...(c && c.prefix < 31 ? [intToIp(c.network + c.size - 1)] : []), "255.255.255.255"];
  const sock = dgram.createSocket("udp4");
  const sent: string[] = [];
  try {
    await new Promise<void>((resolve, reject) => sock.bind(0, () => resolve()).once("error", reject));
    sock.setBroadcast(true);
    for (const to of targets) {
      for (const port of [9, 7]) {
        await new Promise<void>((resolve) => sock.send(packet, port, to, (err) => (err ? resolve() : (sent.push(`${to}:${port}`), resolve()))));
      }
    }
  } finally {
    sock.close();
  }
  return {
    ok: sent.length > 0,
    title: `Wake-on-LAN for ${mac}`,
    lines: sent.length
      ? [`Magic packet sent to ${sent.join(", ")}.`, "Give it a minute, then ping it. Nothing arriving usually means the monitor isn't on that subnet and the router drops broadcasts, or Wake-on-LAN is off in the BIOS or network card."]
      : ["Couldn't send the packet from this server."],
  };
}
