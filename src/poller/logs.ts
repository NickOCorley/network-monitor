/**
 * Syslog (UDP 514) and SNMP trap (UDP 162) receivers. The "logs" job keeps them listening (and
 * retries a port that couldn't be opened); messages queue in memory and are written every two
 * seconds, matched to devices by the sender's address. Serious ones also become events, at most a
 * few per device per ten minutes so a chatty device can't flood notifications.
 */
import dgram from "node:dgram";
import { inArray, lt, sql } from "drizzle-orm";
import * as snmp from "net-snmp";
import { db } from "@/db";
import { devices, interfaces, logMessages } from "@/db/schema";
import { config } from "@/lib/config";
import { parseSyslog, SEVERITY_NAMES } from "@/lib/syslog";
import { describeTrap, trapOid, type TrapVarbind } from "@/lib/traps";
import { displayName, logEvent } from "./inventory";

export const SYSLOG_PORT = 514;
export const TRAP_PORT = 162;

const FLUSH_MS = 2_000;
const QUEUE_MAX = 5_000;
const BATCH = 500;
/** Per device (or unknown sender): this many events per window, then one summary. */
const EVENT_LIMIT = 5;
const EVENT_WINDOW_MS = 10 * 60_000;

type Queued = {
  at: Date;
  source: string;
  kind: "syslog" | "trap";
  severity: number;
  facility: number | null;
  host: string | null;
  app: string | null;
  message: string;
  /** Traps are described at write time, when the port names can be looked up. */
  trap?: { oid: string; varbinds: TrapVarbind[] };
};

type State = {
  syslog: dgram.Socket | null;
  trap: { receiver: { close: (cb?: () => void) => void }; community: string } | null;
  errors: { syslog?: string; trap?: string };
  queue: Queued[];
  received: { syslog: number; trap: number };
  dropped: number;
  rejected: number;
  timer: NodeJS.Timeout | null;
  devices: { at: number; byIp: Map<string, { id: number; name: string }> };
  windows: Map<string, { start: number; count: number; suppressed: number; label: string; deviceId: number | null; href: string }>;
};

const g = globalThis as unknown as { __nmLogs?: State };
const state = (): State =>
  (g.__nmLogs ??= {
    syslog: null,
    trap: null,
    errors: {},
    queue: [],
    received: { syslog: 0, trap: 0 },
    dropped: 0,
    rejected: 0,
    timer: null,
    devices: { at: 0, byIp: new Map() },
    windows: new Map(),
  });

/** "::ffff:10.0.0.5" → "10.0.0.5". */
const plainIp = (a: string) => a.replace(/^::ffff:/, "");

function enqueue(s: State, m: Queued) {
  s.received[m.kind]++;
  if (s.queue.length >= QUEUE_MAX) {
    s.dropped++;
    return;
  }
  s.queue.push(m);
}

function explainBind(err: NodeJS.ErrnoException, port: number): string {
  if (err.code === "EADDRINUSE") return `UDP ${port} is already in use on this server (another syslog or trap receiver?)`;
  if (err.code === "EACCES") return `not allowed to listen on UDP ${port}: ports below 1024 need permission`;
  return `can't listen on UDP ${port}: ${err.message}`;
}

/** Resolves once the socket listens, or with the reason it can't. */
const listening = (sock: dgram.Socket, port: number) =>
  new Promise<string | null>((resolve) => {
    const onError = (err: NodeJS.ErrnoException) => resolve(explainBind(err, port));
    sock.once("error", onError);
    sock.once("listening", () => {
      sock.off("error", onError);
      resolve(null);
    });
  });

async function startSyslog(s: State) {
  const sock = dgram.createSocket({ type: "udp4", reuseAddr: false });
  sock.on("message", (buf, rinfo) => {
    const p = parseSyslog(buf.toString("utf8"));
    enqueue(s, { at: new Date(), source: plainIp(rinfo.address), kind: "syslog", ...p });
  });
  const wait = listening(sock, SYSLOG_PORT);
  sock.bind(SYSLOG_PORT);
  const err = await wait;
  if (err) {
    sock.close();
    s.errors.syslog = err;
    return;
  }
  sock.on("error", (e) => console.error("[logs] syslog socket:", e));
  s.syslog = sock;
  delete s.errors.syslog;
}

type TrapData = { pdu: { type: number; community?: string; enterprise?: string; generic?: number; specific?: number; varbinds?: TrapVarbind[] }; rinfo: { address: string } };

async function startTraps(s: State, community: string) {
  let bindError: ((msg: string) => void) | null = null;
  const receiver = snmp.createReceiver({ port: TRAP_PORT, transport: "udp4", disableAuthorization: true, includeAuthentication: true }, (error: (Error & NodeJS.ErrnoException) | null, data: TrapData | null) => {
    if (error) {
      if (error.syscall === "bind" && bindError) bindError(explainBind(error, TRAP_PORT));
      // Anything else is a packet that isn't a trap we can read (SNMPv3, garbage): skip it.
      return;
    }
    if (!data) return;
    if (community && data.pdu.community !== community) {
      s.rejected++;
      return;
    }
    const varbinds = (data.pdu.varbinds ?? []).map((v) => ({ oid: v.oid, value: v.value }));
    enqueue(s, { at: new Date(), source: plainIp(data.rinfo.address), kind: "trap", severity: 4, facility: null, host: null, app: null, message: "", trap: { oid: trapOid({ ...data.pdu, varbinds }), varbinds } });
  }) as { close: (cb?: () => void) => void; listener: { sockets: Record<string, dgram.Socket> } };
  const sock = Object.values(receiver.listener.sockets)[0]!;
  const err = await new Promise<string | null>((resolve) => {
    bindError = resolve;
    sock.once("listening", () => resolve(null));
  });
  bindError = null;
  if (err) {
    try {
      receiver.close();
    } catch {
      // never bound
    }
    s.errors.trap = err;
    return;
  }
  s.trap = { receiver, community };
  delete s.errors.trap;
}

function stopAll(s: State) {
  s.syslog?.close();
  s.syslog = null;
  s.trap?.receiver.close();
  s.trap = null;
  s.errors = {};
}

/* ------------------------------ Writing ------------------------------ */

async function deviceMap(s: State) {
  if (Date.now() - s.devices.at < 60_000) return s.devices.byIp;
  const rows = await db().select({ id: devices.id, ip: devices.ip, mergedIntoId: devices.mergedIntoId, name: devices.name, hostname: devices.hostname, sysName: devices.sysName }).from(devices);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const byIp = new Map<string, { id: number; name: string }>();
  for (const r of rows) {
    // A merged address belongs to its main device.
    const main = (r.mergedIntoId && byId.get(r.mergedIntoId)) || r;
    byIp.set(r.ip, { id: main.id, name: displayName({ ...main, ip: main.ip }) });
  }
  s.devices = { at: Date.now(), byIp };
  return byIp;
}

async function portNames(deviceIds: number[]): Promise<Map<string, string>> {
  if (!deviceIds.length) return new Map();
  const rows = await db().select({ deviceId: interfaces.deviceId, ifIndex: interfaces.ifIndex, name: interfaces.name, descr: interfaces.descr }).from(interfaces).where(inArray(interfaces.deviceId, deviceIds));
  return new Map(rows.map((r) => [`${r.deviceId}:${r.ifIndex}`, r.name || r.descr || `ifIndex ${r.ifIndex}`]));
}

/** Events for serious messages, a few per sender per window; the rest are summed up once the window ends. */
async function raiseEvents(s: State, rows: (Queued & { deviceId: number | null })[], byIp: Map<string, { id: number; name: string }>) {
  const level = config.logs.eventLevel;
  const now = Date.now();
  for (const [key, w] of s.windows) {
    if (now - w.start < EVENT_WINDOW_MS) continue;
    s.windows.delete(key);
    if (w.suppressed) {
      await logEvent({ deviceId: w.deviceId, label: w.label, type: "log", severity: "warn", message: `${w.suppressed} more serious log message${w.suppressed === 1 ? "" : "s"} from ${w.label} in 10 minutes, not sent one by one`, href: w.href });
    }
  }
  if (level < 0) return;
  for (const r of rows) {
    if (r.severity > level) continue;
    const key = r.deviceId !== null ? `d${r.deviceId}` : `s${r.source}`;
    const label = r.deviceId !== null ? (byIp.get(r.source)?.name ?? r.source) : r.source;
    const href = r.deviceId !== null ? `/logs?device=${r.deviceId}` : `/logs?source=${encodeURIComponent(r.source)}`;
    const w = s.windows.get(key) ?? { start: now, count: 0, suppressed: 0, label, deviceId: r.deviceId, href };
    s.windows.set(key, w);
    if (w.count >= EVENT_LIMIT) {
      w.suppressed++;
      continue;
    }
    w.count++;
    const what = r.kind === "trap" ? "Trap" : `Syslog ${SEVERITY_NAMES[r.severity]?.toLowerCase()}`;
    await logEvent({
      deviceId: r.deviceId,
      label,
      type: "log",
      severity: r.severity <= 2 ? "bad" : "warn",
      message: `${what} from ${label}: ${r.app ? `${r.app}: ` : ""}${r.message}`.slice(0, 400),
      href,
    });
  }
}

async function flush(s: State) {
  if (!s.queue.length) return;
  const batch = s.queue.splice(0, s.queue.length);
  const byIp = await deviceMap(s);
  const trapDevices = [...new Set(batch.filter((m) => m.trap).map((m) => byIp.get(m.source)?.id).filter((id): id is number => id !== undefined))];
  const ports = await portNames(trapDevices);
  const rows = batch.map((m) => {
    const deviceId = byIp.get(m.source)?.id ?? null;
    if (!m.trap) return { ...m, deviceId };
    const t = describeTrap(m.trap.oid, m.trap.varbinds, (i) => (deviceId !== null ? ports.get(`${deviceId}:${i}`) : undefined));
    return { ...m, deviceId, severity: t.severity, app: t.name, message: t.message };
  });
  for (let i = 0; i < rows.length; i += BATCH) {
    await db()
      .insert(logMessages)
      .values(rows.slice(i, i + BATCH).map(({ at, deviceId, source, kind, severity, facility, host, app, message }) => ({ at, deviceId, source, kind, severity, facility, host, app, message })));
  }
  await raiseEvents(s, rows, byIp);
}

/* ------------------------------ The job ------------------------------ */

/** Starts, restarts or stops the listeners to match the settings, and says what's arrived. */
export async function logReceiverJob(): Promise<string> {
  const s = state();
  if (!config.logs.enabled) {
    stopAll(s);
    return "Off (Settings → Syslog and traps)";
  }
  s.timer ??= setInterval(() => {
    flush(s).catch((err) => console.error("[logs] write failed:", err));
  }, FLUSH_MS);
  if (!s.syslog) await startSyslog(s);
  const community = config.logs.trapCommunity;
  if (s.trap && s.trap.community !== community) {
    s.trap.receiver.close();
    s.trap = null;
  }
  if (!s.trap) await startTraps(s, community);

  const got = `${s.received.syslog} syslog message${s.received.syslog === 1 ? "" : "s"} and ${s.received.trap} trap${s.received.trap === 1 ? "" : "s"} since the last check`;
  const extra = [s.dropped ? `${s.dropped} dropped (arriving faster than they could be saved)` : "", s.rejected ? `${s.rejected} trap${s.rejected === 1 ? "" : "s"} with the wrong community ignored` : ""].filter(Boolean);
  s.received = { syslog: 0, trap: 0 };
  s.dropped = 0;
  s.rejected = 0;
  const listeningOn = [s.syslog ? `syslog on UDP ${SYSLOG_PORT}` : "", s.trap ? `traps on UDP ${TRAP_PORT}` : ""].filter(Boolean).join(" and ");
  const problems = [s.errors.syslog ? `Syslog: ${s.errors.syslog}` : "", s.errors.trap ? `Traps: ${s.errors.trap}` : ""].filter(Boolean);
  if (problems.length) throw new Error(`${problems.join(". ")}.${listeningOn ? ` Listening for ${listeningOn}.` : ""}`);
  return [`Listening for ${listeningOn}`, got, ...extra].join(" · ");
}

export async function pruneLogs(): Promise<void> {
  await db()
    .delete(logMessages)
    .where(lt(logMessages.at, sql`now() - ${sql.raw(`interval '${config.logs.keepDays} days'`)}`));
}
