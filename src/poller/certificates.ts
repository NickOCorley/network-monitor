/**
 * Certificate scan, once a day: reads the TLS certificate on the configured ports of every device
 * that is up, and on the site behind every HTTPS service check (by its name, so the certificate
 * people actually get is the one checked). Logs a warning at 30, 14 and 7 days left and when one
 * expires, and an all-clear when a warned-about certificate is replaced.
 *
 * Self-signed certificates are listed but never warned about: nothing trusts them, so their expiry
 * changes nothing. That includes Windows' Remote Desktop certificate, which Windows renews itself.
 */
import net from "node:net";
import tls, { type PeerCertificate } from "node:tls";
import { and, eq, isNull, lt } from "drizzle-orm";
import { db } from "@/db";
import { certificates, devices, serviceChecks, type Certificate } from "@/db/schema";
import { config } from "@/lib/config";
import { mapLimit } from "@/lib/net";
import { displayName, logEvent } from "./inventory";

const TIMEOUT_MS = 5000;
const DAY = 86_400_000;
/** Warning steps, in days left. 0 is "expired". */
const STEPS = [30, 14, 7, 0] as const;
/** Certificates not seen for this long (the port closed, the device left) are dropped. */
const FORGET_AFTER_MS = 7 * DAY;

type Target = { host: string; port: number; deviceId: number | null; servername?: string };

/* ------------------------------ Reading ------------------------------ */

/**
 * RDP only starts TLS after an X.224 connection request that asks for it. This is that request,
 * offering TLS and CredSSP (both run over TLS): TPKT header, X.224 CR, RDP_NEG_REQ.
 */
const RDP_NEG_REQ = Buffer.from(
  [
    "03000013", // TPKT: version 3, 19 bytes in all
    "0ee00000000000", // X.224 connection request
    "0100080003000000", // RDP_NEG_REQ: TLS | CredSSP
  ].join(""),
  "hex",
);

function tlsOver(socket: net.Socket | undefined, t: Target, resolve: (c: PeerCertificate | null) => void) {
  const s = tls.connect({ ...(socket ? { socket } : { host: t.host, port: t.port }), servername: t.servername, rejectUnauthorized: false, timeout: TIMEOUT_MS });
  const done = (c: PeerCertificate | null) => {
    s.destroy();
    socket?.destroy();
    resolve(c);
  };
  s.once("secureConnect", () => {
    const c = s.getPeerCertificate();
    done(c && c.valid_to ? c : null);
  });
  s.once("error", () => done(null));
  s.once("timeout", () => done(null));
}

/** The certificate on host:port, or null when nothing there speaks TLS. */
export function readCertificate(t: Target): Promise<PeerCertificate | null> {
  return new Promise((resolve) => {
    if (t.port !== 3389) return tlsOver(undefined, t, resolve);
    const sock = net.connect({ host: t.host, port: t.port, timeout: TIMEOUT_MS });
    const fail = () => {
      sock.destroy();
      resolve(null);
    };
    sock.once("error", fail);
    sock.once("timeout", fail);
    sock.once("connect", () => sock.write(RDP_NEG_REQ));
    sock.once("data", (b: Buffer) => {
      // X.224 connection confirm (0xd0) carrying RDP_NEG_RSP (type 2) with TLS or CredSSP selected.
      const ok = b.length >= 19 && b[0] === 3 && b[5] === 0xd0 && b[11] === 2 && (b.readUInt32LE(15) & 3) !== 0;
      if (!ok) return fail();
      sock.removeAllListeners("error");
      sock.removeAllListeners("timeout");
      sock.setTimeout(0);
      tlsOver(sock, t, resolve);
    });
  });
}

/* ------------------------------ Describing ------------------------------ */

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

function names(c: PeerCertificate): string[] {
  // Only names a client matches against; AD certificates also carry "othername:<unsupported>".
  return (c.subjectaltname ?? "")
    .split(/,\s*/)
    .map((n) => /^(?:DNS|IP Address):(.+)$/.exec(n.trim())?.[1]?.trim())
    .filter((n): n is string => Boolean(n));
}

/** "R11 (Let's Encrypt)", "corp-DC01-CA". */
function issuerName(c: PeerCertificate): string {
  const cn = first(c.issuer?.CN);
  const o = first(c.issuer?.O);
  return cn && o && !cn.includes(o) ? `${cn} (${o})` : cn || o;
}

const sameName = (a: PeerCertificate["subject"] | undefined, b: PeerCertificate["issuer"] | undefined) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

export const daysLeft = (validTo: Date, now = Date.now()) => Math.floor((validTo.getTime() - now) / DAY);

/** The warning step a certificate is at: 30, 14, 7, 0 (expired), or null when it's fine. */
export function step(days: number): number | null {
  if (days < 0) return 0;
  return [...STEPS].reverse().find((s) => s > 0 && days <= s) ?? null;
}

const dateText = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/* ------------------------------ The job ------------------------------ */

async function targets(): Promise<Target[]> {
  const out = new Map<string, Target>();
  const ports = config.tlsScanPorts;
  if (ports.length) {
    const up = await db()
      .select({ id: devices.id, ip: devices.ip, hostname: devices.hostname })
      .from(devices)
      .where(and(eq(devices.status, "up"), eq(devices.monitored, true), isNull(devices.mergedIntoId)));
    for (const d of up) {
      // A full DNS name picks the right certificate on servers hosting several (SNI); an IP can't.
      const servername = d.hostname?.includes(".") ? d.hostname : undefined;
      for (const port of ports) out.set(`${d.ip}:${port}`, { host: d.ip, port, deviceId: d.id, servername });
    }
  }
  const checks = await db()
    .select({ target: serviceChecks.target, deviceId: serviceChecks.deviceId })
    .from(serviceChecks)
    .where(and(eq(serviceChecks.kind, "http"), eq(serviceChecks.enabled, true)));
  for (const c of checks) {
    let u: URL;
    try {
      u = new URL(c.target);
    } catch {
      continue;
    }
    if (u.protocol !== "https:") continue;
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const port = Number(u.port) || 443;
    out.set(`${host}:${port}`, { host, port, deviceId: c.deviceId, servername: net.isIP(host) ? undefined : host });
  }
  return [...out.values()];
}

/** Saves what one target served, and logs warnings, expiry and renewals. */
async function record(t: Target, c: PeerCertificate, old: Certificate | undefined, label: string, now: Date): Promise<Certificate> {
  const validTo = new Date(c.valid_to);
  const san = names(c);
  const subject = first(c.subject?.CN) || san[0] || "";
  const selfSigned = sameName(c.subject, c.issuer);
  const fingerprint = c.fingerprint256;
  const renewed = Boolean(old && old.fingerprint !== fingerprint);
  let warned = renewed ? null : (old?.warnedDays ?? null);

  const where = `${t.port === 3389 ? "Remote Desktop" : `port ${t.port}`}${t.servername && t.servername !== label ? ` (${t.servername})` : ""}`;
  const href = t.deviceId ? `/devices/${t.deviceId}#certificates` : "/services#certificates";
  const days = daysLeft(validTo, now.getTime());
  const at = selfSigned ? null : step(days);

  if (renewed && old!.warnedDays !== null) {
    await logEvent({ deviceId: t.deviceId, label, type: "certificate", severity: "ok", message: `Certificate on ${where} was replaced: valid until ${dateText(validTo)}`, href });
  }
  if (at !== null && (warned === null || at < warned)) {
    await logEvent({
      deviceId: t.deviceId,
      label,
      type: "certificate",
      severity: at <= 7 ? "bad" : "warn",
      message:
        at === 0
          ? `Certificate for ${subject} on ${where} expired ${-days === 1 ? "yesterday" : `${-days} days ago`} (${dateText(validTo)})`
          : `Certificate for ${subject} on ${where} expires in ${days === 1 ? "1 day" : `${days} days`} (${dateText(validTo)}), issued by ${issuerName(c) || "an unknown CA"}`,
      href,
    });
    warned = at;
  }

  // Only for names people use (HTTPS service checks). A device scan sends its DNS name just to pick
  // the certificate (SNI): a NAS web UI rarely carries it, and nobody browses there by it.
  const nameOk = net.isIP(t.host) || !t.servername ? null : !tls.checkServerIdentity(t.servername, c);

  const values = {
    deviceId: t.deviceId,
    host: t.host,
    port: t.port,
    subject,
    names: san,
    issuer: issuerName(c),
    selfSigned,
    nameOk,
    validFrom: c.valid_from ? new Date(c.valid_from) : null,
    validTo,
    fingerprint,
    warnedDays: warned,
    lastSeenAt: now,
  };
  const [row] = await db()
    .insert(certificates)
    .values({ ...values, firstSeenAt: now })
    .onConflictDoUpdate({ target: [certificates.host, certificates.port], set: values })
    .returning();
  return row!;
}

export async function scanCertificates(): Promise<string> {
  const list = await targets();
  if (!list.length) return "Nothing to scan: no ports set and no HTTPS service checks";
  const now = new Date();
  const known = new Map((await db().select().from(certificates)).map((c) => [`${c.host}:${c.port}`, c]));
  const labels = new Map((await db().select().from(devices)).map((d) => [d.id, displayName(d)]));

  const found = (
    await mapLimit(list, 16, async (t) => {
      const c = await readCertificate(t);
      if (!c) return null;
      return record(t, c, known.get(`${t.host}:${t.port}`), (t.deviceId && labels.get(t.deviceId)) || t.host, now);
    })
  ).filter((c): c is Certificate => c !== null);

  await db().delete(certificates).where(lt(certificates.lastSeenAt, new Date(now.getTime() - FORGET_AFTER_MS)));

  const soon = found.filter((c) => !c.selfSigned && daysLeft(c.validTo, now.getTime()) <= 30);
  const hosts = new Set(found.map((c) => c.host)).size;
  return `${found.length} certificate${found.length === 1 ? "" : "s"} on ${hosts} host${hosts === 1 ? "" : "s"} · ${soon.length ? `${soon.length} expire${soon.length === 1 ? "s" : ""} within 30 days` : "none expire within 30 days"}`;
}

/** Re-reads one device's certificates, for "Scan now" on its page. */
export async function scanDeviceCertificates(deviceId: number): Promise<number> {
  const all = await targets();
  const mine = all.filter((t) => t.deviceId === deviceId);
  const [d] = await db().select().from(devices).where(eq(devices.id, deviceId));
  if (!d) return 0;
  // A device that's down isn't in the list: try it anyway when asked.
  if (!mine.length) for (const port of config.tlsScanPorts) mine.push({ host: d.ip, port, deviceId, servername: d.hostname?.includes(".") ? d.hostname : undefined });
  const known = new Map((await db().select().from(certificates)).map((c) => [`${c.host}:${c.port}`, c]));
  const now = new Date();
  const got = await mapLimit(mine, 8, async (t) => {
    const c = await readCertificate(t);
    return c ? record(t, c, known.get(`${t.host}:${t.port}`), displayName(d), now) : null;
  });
  return got.filter(Boolean).length;
}
