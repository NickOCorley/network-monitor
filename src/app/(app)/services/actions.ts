"use server";

import { eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { devices, jobs, serviceChecks, type ServiceKind } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { config } from "@/lib/config";
import { isIPv4 } from "@/lib/net";
import { INTERVAL_OPTIONS, parseStatuses, SERVICE_KINDS, WELL_KNOWN_PORTS } from "@/lib/service-options";
import { fetchDomainControllers } from "@/poller/ad";
import { scanDeviceCertificates } from "@/poller/certificates";
import { displayName } from "@/poller/inventory";
import { recordServiceResult, runServiceCheck, type ServiceResult } from "@/poller/services";
import type { FormState } from "../actions";

const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i;
const field = (fd: FormData, name: string) => String(fd.get(name) ?? "").trim();
const echo = (fd: FormData): Record<string, string> => Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$")).map(([k, v]) => [k, String(v)]));

function refresh(deviceId: number | null) {
  revalidatePath("/services");
  if (deviceId) revalidatePath(`/devices/${deviceId}`);
}

/** "It works: HTTP 200 in 45 ms" or the reason it didn't. */
function resultText(r: ServiceResult): string {
  const t = r.latencyMs === null ? "" : ` in ${r.latencyMs < 10 ? r.latencyMs.toFixed(1) : Math.round(r.latencyMs)} ms`;
  return r.ok ? `it works${r.detail ? ` (${r.detail}${t})` : t}` : (r.error ?? "it failed");
}

/** Checks a saved check right away, so the form can say whether it works. */
async function runNow(id: number): Promise<ServiceResult | null> {
  const [row] = await db().select({ c: serviceChecks, d: devices }).from(serviceChecks).leftJoin(devices, eq(devices.id, serviceChecks.deviceId)).where(eq(serviceChecks.id, id));
  if (!row) return null;
  const r = await runServiceCheck(row.c, row.d?.ip ?? null);
  await recordServiceResult(row.c, row.d, r);
  return r;
}

function defaultName(kind: ServiceKind, target: string, port: number | null): string {
  if (kind === "http") {
    try {
      const u = new URL(target);
      return u.pathname.length > 1 ? `${u.host}${u.pathname}` : u.host;
    } catch {
      return "Web page";
    }
  }
  if (kind === "tcp") return (port && WELL_KNOWN_PORTS[port]) || `Port ${port}`;
  if (kind === "dns") return "DNS";
  return port === 636 ? "Domain controller (LDAPS)" : "Domain controller (LDAP)";
}

/** Add (no id) or edit a check, then run it once. */
export async function saveServiceCheck(_: FormState, fd: FormData): Promise<FormState> {
  await requireUser();
  const fieldErrors: Record<string, string> = {};
  const id = Number(field(fd, "id")) || null;
  const kind = field(fd, "kind") as ServiceKind;
  let target = field(fd, "target");
  const query = field(fd, "query");
  const expect = field(fd, "expect");
  const statuses = field(fd, "statuses") || "200-399";
  const verifyTls = fd.get("verifyTls") === "on";
  const intervalSec = Number(field(fd, "intervalSec"));
  const portRaw = field(fd, "port");
  let port: number | null = portRaw ? Number(portRaw) : null;

  let deviceId: number | null = Number(field(fd, "deviceId")) || null;
  if (deviceId && !(await db().select({ id: devices.id }).from(devices).where(eq(devices.id, deviceId))).length) deviceId = null;
  const needHost = !deviceId;

  if (!SERVICE_KINDS.some((k) => k.value === kind)) fieldErrors.kind = "Pick what to check.";
  if (!INTERVAL_OPTIONS.some((o) => Number(o.value) === intervalSec)) fieldErrors.intervalSec = "Pick how often to check.";

  if (kind === "http") {
    if (target && !/^https?:\/\//i.test(target)) target = `https://${target}`;
    try {
      const u = new URL(target);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
    } catch {
      fieldErrors.target = "Enter a web address, like https://intranet.example.local/.";
    }
    if (!parseStatuses(statuses)) fieldErrors.statuses = "Use status codes and ranges, like 200-299, 401.";
    port = null;
  } else {
    if (target && !isIPv4(target) && !HOST_RE.test(target)) fieldErrors.target = "Enter an IP address or host name.";
    else if (!target && needHost) fieldErrors.target = "Enter an address, or add the check from the device's page.";
  }
  if (kind === "tcp" && (!port || !Number.isInteger(port) || port < 1 || port > 65535)) fieldErrors.port = "Enter a port from 1 to 65535.";
  if (kind === "ldap") port = port === 636 ? 636 : 389;
  if (kind === "dns") {
    port = null;
    if (!HOST_RE.test(query) || !query.includes(".")) fieldErrors.query = "Enter a name to look up, like dc01.corp.example.com.";
    if (expect && !isIPv4(expect)) fieldErrors.expect = "Enter an IPv4 address, or leave it empty to accept any answer.";
  }
  if (Object.keys(fieldErrors).length) return { error: "Check the highlighted fields.", fieldErrors, values: echo(fd) };

  const name = field(fd, "name") || defaultName(kind, target, port);
  const values = {
    deviceId,
    name,
    kind,
    target,
    port,
    query: kind === "dns" ? query : "",
    expect: kind === "http" || kind === "dns" ? expect : "",
    statuses: kind === "http" ? statuses : "200-399",
    verifyTls: kind === "http" || kind === "ldap" ? verifyTls : false,
    intervalSec,
  };
  let savedId = id;
  if (id) {
    // What it checks may have changed: start its state over rather than carry an old outage.
    const [old] = await db().select({ deviceId: serviceChecks.deviceId }).from(serviceChecks).where(eq(serviceChecks.id, id));
    if (!old) return { error: "That check was removed." };
    await db()
      .update(serviceChecks)
      .set({ ...values, status: "unknown", failures: 0, statusChangedAt: null })
      .where(eq(serviceChecks.id, id));
    if (old.deviceId !== deviceId) refresh(old.deviceId);
  } else {
    const [row] = await db().insert(serviceChecks).values(values).returning({ id: serviceChecks.id });
    savedId = row!.id;
  }
  const r = await runNow(savedId!);
  refresh(deviceId);
  const verb = id ? "saved" : "added";
  // Saved either way: `ok` says so (the form resets), `error` says the service isn't working yet.
  return r && !r.ok ? { ok: `${name} ${verb}.`, error: `The first check failed: ${resultText(r)}` } : { ok: `${name} ${verb}${r ? `: ${resultText(r)}` : ""}.` };
}

export async function deleteServiceCheck(id: number) {
  await requireUser();
  const [row] = await db().delete(serviceChecks).where(eq(serviceChecks.id, id)).returning({ deviceId: serviceChecks.deviceId });
  refresh(row?.deviceId ?? null);
}

export async function setServiceCheckEnabled(id: number, enabled: boolean) {
  await requireUser();
  // Paused checks forget their state, so resuming doesn't report an outage from before.
  const [row] = await db()
    .update(serviceChecks)
    .set({ enabled, ...(enabled ? {} : { status: "unknown", failures: 0, statusChangedAt: null, lastError: null, lastLatencyMs: null, lastDetail: null }) })
    .where(eq(serviceChecks.id, id))
    .returning({ deviceId: serviceChecks.deviceId });
  if (enabled) await runNow(id);
  refresh(row?.deviceId ?? null);
}

/** Runs one check now and says how it went. */
export async function checkServiceNow(id: number): Promise<FormState> {
  await requireUser();
  const r = await runNow(id);
  const [row] = await db().select({ name: serviceChecks.name, deviceId: serviceChecks.deviceId }).from(serviceChecks).where(eq(serviceChecks.id, id));
  refresh(row?.deviceId ?? null);
  if (!r || !row) return { error: "That check was removed." };
  return r.ok ? { ok: `${row.name}: ${resultText(r).replace(/^it works/, "working")}` } : { error: `${row.name}: ${resultText(r)}` };
}

/**
 * One LDAP check per domain controller in the directory, attached to its device when the monitor
 * knows it. Uses the same scheme (LDAP or LDAPS) and certificate setting as Settings → Active Directory.
 */
export async function addDomainControllerChecks(): Promise<FormState> {
  await requireUser();
  if (!config.ad.configured) return { error: "Set up Settings → Active Directory first: the checks bind with its directory account." };
  let dcs: string[];
  try {
    dcs = await fetchDomainControllers();
  } catch (err) {
    return { error: (err as Error).message };
  }
  if (!dcs.length) return { error: "The directory didn't list any domain controllers under the search base." };

  const ldaps = /^ldaps:/i.test(config.ad.url);
  const port = ldaps ? 636 : 389;
  const existing = await db().select({ target: serviceChecks.target, deviceId: serviceChecks.deviceId }).from(serviceChecks).where(eq(serviceChecks.kind, "ldap"));
  // Devices know their name in full or short form.
  const names = [...new Set([...dcs, ...dcs.map((d) => d.split(".")[0]!)])];
  const known = await db()
    .select()
    .from(devices)
    .where(inArray(sql<string>`lower(${devices.hostname})`, names));

  const added: string[] = [];
  const ids: number[] = [];
  for (const dc of dcs) {
    const short = dc.split(".")[0]!;
    const d = known.find((k) => k.hostname?.toLowerCase() === dc || k.hostname?.toLowerCase() === short) ?? null;
    if (existing.some((e) => e.target.toLowerCase() === dc || (d && e.deviceId === d.id))) continue;
    const [row] = await db()
      .insert(serviceChecks)
      .values({ deviceId: d?.id ?? null, name: `${ldaps ? "LDAPS" : "LDAP"} on ${d ? displayName(d) : short.toUpperCase()}`, kind: "ldap", target: dc, port, verifyTls: config.ad.verifyTls, intervalSec: 60 })
      .returning({ id: serviceChecks.id });
    ids.push(row!.id);
    added.push(short.toUpperCase());
  }
  if (!added.length) return { ok: `All ${dcs.length} domain controller${dcs.length === 1 ? " already has" : "s already have"} a check.` };
  await Promise.all(ids.map(runNow));
  await db().insert(jobs).values({ name: "services", requestedAt: new Date() }).onConflictDoUpdate({ target: jobs.name, set: { requestedAt: sql`now()` } });
  revalidatePath("/services");
  return { ok: `Added checks for ${added.length} domain controller${added.length === 1 ? "" : "s"}: ${added.join(", ")}.` };
}


/** Starts the certificate scan now (it runs daily). */
export async function scanCertificatesNow(): Promise<FormState> {
  await requireUser();
  await db().insert(jobs).values({ name: "certificates", requestedAt: new Date() }).onConflictDoUpdate({ target: jobs.name, set: { requestedAt: sql`now()` } });
  return { ok: "Scanning certificates. Results appear within a minute." };
}

/** Re-reads one device's certificates and says how many it found. */
export async function scanDeviceCertificatesNow(deviceId: number): Promise<FormState> {
  await requireUser();
  const n = await scanDeviceCertificates(deviceId);
  revalidatePath(`/devices/${deviceId}`);
  revalidatePath("/services");
  return n ? { ok: `Found ${n} certificate${n === 1 ? "" : "s"}.` } : { error: config.tlsScanPorts.length ? `No TLS on ports ${config.tlsScanPorts.join(", ")}.` : "The certificate scan has no ports: set them in Settings → Monitoring." };
}
