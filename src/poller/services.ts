/**
 * Service checks: web pages, TCP ports, DNS servers and domain controllers. The job runs every 15
 * seconds and checks whatever is due on its own interval. A check goes down after two failures in a
 * row, so one dropped connection isn't an outage, and comes back up on the first success. Both
 * changes are logged as "service" events, which notifications pick up.
 */
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { lookup, Resolver } from "node:dns/promises";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices, serviceChecks, serviceSamples, type Device, type ServiceCheck, type ServiceStatus } from "@/db/schema";
import { duration } from "@/lib/format";
import { mapLimit } from "@/lib/net";
import { parseStatuses, statusAllowed } from "@/lib/service-options";
import { checkDomainController } from "./ad";
import { displayName, logEvent } from "./inventory";
import { syncServiceOutages } from "./outages";

export const SERVICE_TICK_MS = 15_000;
const TIMEOUT_MS = 10_000;
/** Failures in a row before a check is down. */
const CONFIRM = 2;
/** Most of a page read when looking for text. */
const MAX_BODY = 1024 * 1024;

export type ServiceResult = { ok: boolean; latencyMs: number | null; error?: string; detail?: string };

const ms = (t0: number) => performance.now() - t0;

/** Turns socket and TLS errors into something a person can act on. */
function explain(err: unknown, where: string): string {
  const e = err as Error & { code?: string };
  const code = e.code ?? e.name;
  if (code === "ABORT_ERR" || e.name === "AbortError" || code === "TimeoutError" || code === "ETIMEDOUT") return `No response from ${where} within ${TIMEOUT_MS / 1000} seconds`;
  if (code === "ECONNREFUSED") return `${where} refused the connection: nothing is listening`;
  if (code === "ECONNRESET") return `${where} closed the connection`;
  if (code === "EHOSTUNREACH" || code === "ENETUNREACH") return `${where} is unreachable from the monitor`;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `Couldn't look up ${where.replace(/:\d+$/, "")}`;
  if (code === "CERT_HAS_EXPIRED") return "The certificate has expired";
  if (code === "ERR_TLS_CERT_ALTNAME_INVALID") return "The certificate is for a different name";
  if (/SELF_SIGNED|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(code ?? "")) return "The certificate isn't trusted (self-signed or from an unknown CA)";
  return e.message || code || "Failed";
}

/* ------------------------------ Web ------------------------------ */

type Reply = { status: number; location?: string; body: string };

function fetchOnce(url: URL, verifyTls: boolean, wantBody: boolean, signal: AbortSignal): Promise<Reply> {
  const mod = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request(url, { method: "GET", signal, rejectUnauthorized: verifyTls, headers: { "user-agent": "network-monitor (service check)", accept: "*/*" } }, (res) => {
      const status = res.statusCode ?? 0;
      const location = res.headers.location;
      if (!wantBody) {
        res.resume();
        res.once("end", () => resolve({ status, location, body: "" }));
        res.once("error", reject);
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        chunks.push(c);
        size += c.length;
        if (size >= MAX_BODY) res.destroy();
      });
      const done = () => resolve({ status, location, body: Buffer.concat(chunks).toString("utf8") });
      res.once("end", done);
      res.once("close", done);
      res.once("error", (err) => (size >= MAX_BODY ? done() : reject(err)));
    });
    req.once("error", reject);
    req.end();
  });
}

async function checkHttp(c: Pick<ServiceCheck, "target" | "expect" | "statuses" | "verifyTls">): Promise<ServiceResult> {
  const t0 = performance.now();
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url: URL;
  try {
    url = new URL(c.target);
  } catch {
    return { ok: false, latencyMs: null, error: "Not a valid web address" };
  }
  const ranges = parseStatuses(c.statuses) ?? [[200, 399]];
  try {
    // Redirects are followed (a login page usually redirects), up to five.
    for (let hop = 0; ; hop++) {
      const r = await fetchOnce(url, c.verifyTls, Boolean(c.expect), signal);
      const redirect = r.status >= 300 && r.status < 400 && r.location;
      if (redirect && hop < 5) {
        url = new URL(r.location!, url);
        continue;
      }
      const latencyMs = ms(t0);
      if (redirect) return { ok: false, latencyMs, detail: `HTTP ${r.status}`, error: `Redirected more than 5 times (last to ${r.location})` };
      const detail = `HTTP ${r.status}${hop ? ` after ${hop} redirect${hop === 1 ? "" : "s"}` : ""}`;
      if (!statusAllowed(r.status, ranges)) return { ok: false, latencyMs, detail, error: `The server answered HTTP ${r.status}${http.STATUS_CODES[r.status] ? ` (${http.STATUS_CODES[r.status]})` : ""}` };
      if (c.expect && !r.body.toLowerCase().includes(c.expect.toLowerCase())) return { ok: false, latencyMs, detail, error: `The page doesn't contain "${c.expect}"` };
      return { ok: true, latencyMs, detail };
    }
  } catch (err) {
    return { ok: false, latencyMs: null, error: explain(err, url.host) };
  }
}

/* ------------------------------ TCP ------------------------------ */

function checkTcp(host: string, port: number): Promise<ServiceResult> {
  const t0 = performance.now();
  return new Promise((resolve) => {
    const sock = net.connect({ host, port, timeout: TIMEOUT_MS });
    const finish = (r: ServiceResult) => {
      sock.destroy();
      resolve(r);
    };
    sock.once("connect", () => finish({ ok: true, latencyMs: ms(t0), detail: "Connected" }));
    sock.once("timeout", () => finish({ ok: false, latencyMs: null, error: `No answer on port ${port} within ${TIMEOUT_MS / 1000} seconds` }));
    sock.once("error", (err) => finish({ ok: false, latencyMs: null, error: (err as NodeJS.ErrnoException).code === "ECONNREFUSED" ? `Port ${port} refused the connection: nothing is listening` : explain(err, `${host}:${port}`) }));
  });
}

/* ------------------------------ DNS ------------------------------ */

async function checkDns(server: string, name: string, expect: string): Promise<ServiceResult> {
  const resolver = new Resolver({ timeout: 3000, tries: 2 });
  try {
    // The resolver wants an address, not a name.
    resolver.setServers([net.isIP(server) ? server : (await lookup(server)).address]);
  } catch (err) {
    return { ok: false, latencyMs: null, error: explain(err, server) };
  }
  const t0 = performance.now();
  try {
    const addrs = await resolver.resolve4(name);
    const latencyMs = ms(t0);
    const detail = addrs.slice(0, 4).join(", ") + (addrs.length > 4 ? ` +${addrs.length - 4}` : "");
    if (expect && !addrs.includes(expect)) return { ok: false, latencyMs, detail, error: `${name} resolved to ${detail}, not ${expect}` };
    return { ok: true, latencyMs, detail };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    // An answer, just not the one wanted: the server is working, the record isn't.
    if (code === "ENOTFOUND" || code === "ENODATA") return { ok: false, latencyMs: ms(t0), error: `${server} says ${name} doesn't exist` };
    if (code === "ESERVFAIL") return { ok: false, latencyMs: ms(t0), error: `${server} failed to look up ${name} (SERVFAIL)` };
    if (code === "EREFUSED") return { ok: false, latencyMs: ms(t0), error: `${server} refused to look up ${name}` };
    return { ok: false, latencyMs: null, error: code === "ETIMEOUT" || code === "ECONNREFUSED" ? `${server} didn't answer` : code || "Lookup failed" };
  }
}

/* ------------------------------ LDAP ------------------------------ */

async function checkLdap(host: string, port: number, verifyTls: boolean): Promise<ServiceResult> {
  const t0 = performance.now();
  const scheme = port === 636 || port === 3269 ? "ldaps" : "ldap";
  try {
    const name = await checkDomainController(`${scheme}://${host}:${port}`, verifyTls, TIMEOUT_MS);
    return { ok: true, latencyMs: ms(t0), detail: name };
  } catch (err) {
    return { ok: false, latencyMs: null, error: (err as Error).message };
  }
}

/* ------------------------------ Running ------------------------------ */

type Checkable = Pick<ServiceCheck, "kind" | "target" | "port" | "query" | "expect" | "statuses" | "verifyTls">;

/** One check, right now. `deviceIp` stands in for an empty target. */
export function runServiceCheck(c: Checkable, deviceIp: string | null): Promise<ServiceResult> {
  const host = c.target || deviceIp || "";
  if (c.kind === "http") return checkHttp(c);
  if (!host) return Promise.resolve({ ok: false, latencyMs: null, error: "No address to check: set one, or attach the check to a device" });
  if (c.kind === "tcp") return checkTcp(host, c.port ?? 0);
  if (c.kind === "dns") return checkDns(host, c.query, c.expect);
  return checkLdap(host, c.port ?? 389, c.verifyTls);
}

/** Saves a result, moves the check up or down, and logs the change. */
export async function recordServiceResult(c: ServiceCheck, d: Device | null, r: ServiceResult, now = new Date()): Promise<ServiceStatus> {
  const failures = r.ok ? 0 : c.failures + 1;
  const status: ServiceStatus = r.ok ? "up" : failures >= CONFIRM || c.status === "down" ? "down" : c.status;
  const changed = status !== c.status;
  await db()
    .update(serviceChecks)
    .set({
      status,
      failures,
      statusChangedAt: changed ? now : c.statusChangedAt,
      lastCheckedAt: now,
      lastLatencyMs: r.latencyMs,
      lastError: r.ok ? null : (r.error ?? "Failed"),
      lastDetail: r.detail ?? null,
    })
    .where(eq(serviceChecks.id, c.id));
  await db().insert(serviceSamples).values({ checkId: c.id, at: now, ok: r.ok, latencyMs: r.latencyMs });

  // A new check that works is not news; one that starts out broken is.
  if (changed && !(c.status === "unknown" && status === "up")) {
    // duration() takes seconds and shows minutes at the least.
    const since = c.statusChangedAt ? ` after ${duration(Math.max(60, Math.round((now.getTime() - c.statusChangedAt.getTime()) / 1000)))}` : "";
    await logEvent({
      deviceId: c.deviceId,
      label: d ? displayName(d) : c.name,
      type: "service",
      severity: status === "down" ? "bad" : "ok",
      // Without a device the label is the check name already: don't say it twice.
      message: d
        ? status === "down" ? `${c.name} is down: ${r.error ?? "failed"}` : `${c.name} is back up${since}`
        : status === "down" ? `Down: ${r.error ?? "failed"}` : `Back up${since}`,
      href: c.deviceId ? `/devices/${c.deviceId}#services` : "/services",
    });
  }
  return status;
}

/** The job: every enabled check that's due. */
export async function serviceChecksAll(): Promise<string> {
  const rows = await db().select({ c: serviceChecks, d: devices }).from(serviceChecks).leftJoin(devices, eq(devices.id, serviceChecks.deviceId)).where(eq(serviceChecks.enabled, true));
  // Also when nothing runs: a check paused or edited since the last tick closes its outage here.
  await syncServiceOutages();
  if (!rows.length) return "No service checks";
  const now = Date.now();
  // A little slack, so a check on a 30-second interval isn't pushed to 45 by the 15-second tick.
  const due = rows.filter(({ c }) => !c.lastCheckedAt || now - c.lastCheckedAt.getTime() >= c.intervalSec * 1000 - SERVICE_TICK_MS / 2);
  const after = new Map<number, ServiceStatus>();
  await mapLimit(due, 16, async ({ c, d }) => after.set(c.id, await recordServiceResult(c, d, await runServiceCheck(c, d?.ip ?? null))));
  const down = rows.filter(({ c }) => (after.get(c.id) ?? c.status) === "down").length;
  if (due.length) await syncServiceOutages();
  return `${rows.length} check${rows.length === 1 ? "" : "s"} · ${due.length} run · ${down} down`;
}
