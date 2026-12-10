/**
 * Reachability checks: ICMP ping, then a TCP connect fallback for hosts that drop ICMP
 * (Windows Firewall does by default). A refused TCP connection still proves the host is up.
 *
 * ICMP uses the system `ping` (busybox in the Docker image). It runs as a non-root user through
 * unprivileged ICMP sockets, which Docker allows by default (net.ipv4.ping_group_range).
 */
import { execFile } from "node:child_process";
import net from "node:net";
import { config } from "@/lib/config";

export type ProbeResult = { up: boolean; latencyMs: number | null; via: "icmp" | "tcp" | null };

const isWindows = process.platform === "win32";

export function icmpPing(ip: string, timeoutMs = 1000): Promise<number | null> {
  const args = isWindows ? ["-n", "1", "-w", String(timeoutMs), ip] : ["-c", "1", "-W", String(Math.max(1, Math.round(timeoutMs / 1000))), ip];
  const started = performance.now();
  return new Promise((resolve) => {
    execFile("ping", args, { timeout: timeoutMs + 2000, windowsHide: true }, (error, stdout) => {
      const out = String(stdout);
      // Windows prints "Destination host unreachable" with exit code 0, so check for a real reply.
      const replied = !error && (isWindows ? /TTL=/i.test(out) : /bytes from/i.test(out));
      if (!replied) return resolve(null);
      const m = out.match(/time[=<]\s*([\d.]+)\s*ms/i);
      resolve(m ? Number(m[1]) : Math.round(performance.now() - started));
    });
  });
}

/** Resolves with the connect time in ms when the port answers (open or refused), or null on timeout. */
export function tcpProbe(ip: string, port: number, timeoutMs = 800): Promise<number | null> {
  return new Promise((resolve) => {
    const started = performance.now();
    const socket = new net.Socket();
    let done = false;
    const finish = (alive: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(alive ? Math.round((performance.now() - started) * 10) / 10 : null);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", (err: NodeJS.ErrnoException) => finish(err.code === "ECONNREFUSED"));
    socket.connect(port, ip);
  });
}

export async function probe(ip: string, opts: { tcp?: boolean } = {}): Promise<ProbeResult> {
  const icmp = await icmpPing(ip);
  if (icmp !== null) return { up: true, latencyMs: icmp, via: "icmp" };
  if (opts.tcp === false) return { up: false, latencyMs: null, via: null };
  const ports = config.tcpProbePorts;
  if (ports.length === 0) return { up: false, latencyMs: null, via: null };
  const results = await Promise.all(ports.map((p) => tcpProbe(ip, p)));
  const hits = results.filter((r): r is number => r !== null);
  if (hits.length === 0) return { up: false, latencyMs: null, via: null };
  return { up: true, latencyMs: Math.min(...hits), via: "tcp" };
}
