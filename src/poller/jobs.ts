/**
 * Background jobs. Each returns a one-line summary that the Settings page shows.
 * Scheduling lives in ./scheduler.ts.
 */
import { and, asc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { deviceMetrics, deviceSsh, devices, events, fdbEntries, internetOutages, internetSamples, interfaceSamples, interfaces, metricSamples, pingSamples, serviceSamples, snmpProfiles, subnets, type Device, type DeviceKind, type MetricStatus, type Subnet } from "@/db/schema";
import { config } from "@/lib/config";
import { cidrHosts, mapLimit, parseCidr, vendorFromMac } from "@/lib/net";
import { updateOui } from "@/lib/oui";
import { backupDevice } from "@/lib/ssh";
import { applyMonitoringRules } from "@/lib/monitoring";
import { fetchComputers } from "./ad";
import { readArpTable } from "./arp";
import { forwardLookup, reverseLookup } from "./dns";
import { displayName, logEvent, removeSource, upsertDevice, inferKind, mergeAddresses, releaseOrphanAddresses } from "./inventory";
import { nbstat } from "./netbios";
import { probe } from "./probe";
import { getArp, getFdb, getInterfaces, getSystem, getOwnAddresses } from "./snmp";
import { ALERT_GROUPS, collectHealth, type Reading } from "./health";
import { interfaceAlerts } from "./interface-alerts";
import { pruneAddressHistory, recordSightings, type Sighting } from "./addresses";
import { pruneOutages, syncDeviceOutages } from "./outages";
import { pruneLogs } from "./logs";
import { fetchUnifi } from "./unifi";

const minutes = (n: number) => n * 60_000;
const ago = (ms: number) => new Date(Date.now() - ms);
/** Discovery skips only devices a person hid by MAC; types that aren't monitored are still discovered. */
const notHiddenByMac = sql`${devices.hidden} is distinct from 'mac'`;

/* ------------------------------------------------------------------ */
/* Ping                                                                 */
/* ------------------------------------------------------------------ */

export async function pingAll(): Promise<string> {
  // Types turned on or off in Settings, overrides, hidden MACs and newly identified devices take
  // effect here at the latest.
  await applyMonitoringRules();
  // Merged addresses are covered by their device.
  const list = await db().select().from(devices).where(and(eq(devices.monitored, true), isNull(devices.mergedIntoId)));
  const now = new Date();
  const results = await mapLimit(list, config.scanConcurrency, async (d) => ({ d, r: await probe(d.ip) }));

  let up = 0;
  let down = 0;
  for (const { d, r } of results) {
    if (r.up) {
      up++;
      await db()
        .update(devices)
        .set({
          status: "up",
          failCount: 0,
          latencyMs: r.latencyMs,
          lastSeenAt: now,
          lastCheckedAt: now,
          ...(d.status !== "up" ? { statusChangedAt: now } : {}),
        })
        .where(eq(devices.id, d.id));
      if (d.status === "down") {
        await logEvent({ deviceId: d.id, label: displayName(d), type: "up", severity: "ok", message: `${displayName(d)} (${d.ip}) is back up` });
      }
    } else {
      const fails = d.failCount + 1;
      const goesDown = fails >= config.downAfterFails && d.status !== "down";
      if (fails >= config.downAfterFails) down++;
      await db()
        .update(devices)
        .set({ failCount: fails, lastCheckedAt: now, latencyMs: null, ...(goesDown ? { status: "down", statusChangedAt: now } : {}) })
        .where(eq(devices.id, d.id));
      if (goesDown) {
        await logEvent({ deviceId: d.id, label: displayName(d), type: "down", severity: "bad", message: `${displayName(d)} (${d.ip}) is not responding` });
      }
    }
  }
  if (results.length) {
    await db()
      .insert(pingSamples)
      .values(results.map(({ d, r }) => ({ deviceId: d.id, at: now, latencyMs: r.up ? r.latencyMs : null })));
  }
  await syncDeviceOutages();
  return `${list.length} checked · ${up} up · ${down} down`;
}

/* ------------------------------------------------------------------ */
/* Subnet sweep                                                         */
/* ------------------------------------------------------------------ */

export async function scanSubnet(subnet: Subnet): Promise<string> {
  const started = Date.now();
  const cidr = parseCidr(subnet.cidr);
  if (!cidr) throw new Error(`Invalid CIDR ${subnet.cidr}`);
  const hosts = cidrHosts(cidr);
  const now = new Date();

  const alive = (await mapLimit(hosts, config.scanConcurrency, async (ip) => ({ ip, r: await probe(ip) }))).filter((x) => x.r.up);
  // MACs the sweep just put in the ARP table: a hidden MAC at a new address is known as hidden from the start.
  const arp = await readArpTable();
  let added = 0;
  await mapLimit(alive, 16, async ({ ip, r }) => {
    const hostname = await reverseLookup(ip);
    const { created } = await upsertDevice(ip, "scan", { fill: { hostname, mac: arp.get(ip) }, up: true, latencyMs: r.latencyMs });
    if (created) added++;
    // Devices that aren't monitored aren't pinged, so the sweep is what keeps them "up" (and so
    // still tried by identification and SNMP discovery). Monitored ones are the ping job's.
    else
      await db()
        .update(devices)
        .set({ lastSeenAt: now, status: sql`case when ${devices.monitored} then ${devices.status} else 'up' end` })
        .where(eq(devices.ip, ip));
  });

  // Learn MACs (and so vendors and device types) for what answered.
  if (alive.length) await identifyDevices(alive.map((a) => a.ip)).catch((err) => console.error("[poller] identify after scan:", err));
  await applyMonitoringRules();

  const ms = Date.now() - started;
  await db()
    .update(subnets)
    .set({ lastScanAt: now, lastScanFound: alive.length, lastScanMs: ms })
    .where(eq(subnets.id, subnet.id));
  return `${subnet.cidr}: ${alive.length} responding, ${added} new (${Math.round(ms / 1000)}s)`;
}

/** Scans every subnet that is due (or was asked for with "Scan now"), one at a time. */
export async function scanDueSubnets(): Promise<string | null> {
  const list = await db().select().from(subnets).orderBy(asc(subnets.id));
  const due = list.filter((s) => {
    if (s.scanRequestedAt && (!s.lastScanAt || s.scanRequestedAt > s.lastScanAt)) return true;
    if (!s.scanEnabled) return false;
    return !s.lastScanAt || Date.now() - s.lastScanAt.getTime() >= minutes(s.scanIntervalMin);
  });
  if (!due.length) return null;
  const out: string[] = [];
  for (const s of due) {
    try {
      out.push(await scanSubnet(s));
    } catch (err) {
      out.push(`${s.cidr}: ${(err as Error).message}`);
      await db().update(subnets).set({ lastScanAt: new Date() }).where(eq(subnets.id, s.id));
    }
  }
  return out.join(" · ");
}

/* ------------------------------------------------------------------ */
/* Identification: MAC → vendor → device type                           */
/* ------------------------------------------------------------------ */

/**
 * Fills in MAC, vendor, NetBIOS name and device type for devices that are up and still missing
 * some of them. MACs come from the local ARP table (same subnet as the server, host networking only)
 * and NetBIOS (Windows and Hyper-V VMs, any subnet). `ips` limits it to those addresses.
 */
export async function identifyDevices(ips?: string[]): Promise<string> {
  const arp = await readArpTable();
  await recordSightings("local", [...arp].map(([ip, mac]) => ({ ip, mac })));
  const netbios: Sighting[] = [];
  const rows = await db()
    .select()
    .from(devices)
    .where(and(eq(devices.status, "up"), ips ? inArray(devices.ip, ips) : undefined));
  const candidates = rows.filter((d) => !d.mac || !d.vendor || !d.hostname || (d.kind === "unknown" && !d.kindLocked));

  let macs = 0;
  let names = 0;
  let vendors = 0;
  let kinds = 0;
  await mapLimit(candidates, 32, async (d) => {
    let mac = d.mac ?? arp.get(d.ip) ?? null;
    const nb = config.netbiosLookup && (!mac || !d.hostname) ? await nbstat(d.ip, 1000) : null;
    mac = mac ?? nb?.mac ?? null;
    if (nb?.mac) netbios.push({ ip: d.ip, mac: nb.mac });
    const hostname = d.hostname ? undefined : (nb?.name?.toLowerCase() ?? undefined);
    await upsertDevice(d.ip, "scan", { fill: { mac, hostname }, addSource: false });
    const [after] = await db().select({ mac: devices.mac, vendor: devices.vendor, hostname: devices.hostname, kind: devices.kind }).from(devices).where(eq(devices.id, d.id));
    if (!after) return;
    if (!d.mac && after.mac) macs++;
    if (!d.hostname && after.hostname) names++;
    if (!d.vendor && after.vendor) vendors++;
    if (d.kind === "unknown" && after.kind !== "unknown") kinds++;
  });
  await recordSightings("netbios", netbios);
  // A new MAC can match a hidden one, a new type can be one that's (not) monitored.
  await applyMonitoringRules();
  return `${candidates.length} checked · ${macs} MACs found · ${names} names from NetBIOS · ${vendors} vendors · ${kinds} device types guessed`;
}

/** Weekly refresh of the IEEE vendor list. */
export async function ouiUpdate(): Promise<string> {
  const msg = await updateOui();
  // New prefixes may name devices that had none.
  const named = await identifyDevices();
  return `${msg} · ${named}`;
}

/* ------------------------------------------------------------------ */
/* SNMP                                                                 */
/* ------------------------------------------------------------------ */

/** Network gear: SNMP is often turned on after the device was first found, so it is retried sooner. */
const SNMP_INFRA_KINDS: DeviceKind[] = ["ap", "switch", "router", "firewall"];
const SNMP_RETRY_MIN = 24 * 60;
const SNMP_INFRA_RETRY_MIN = 60;

/**
 * Tries each SNMP profile against devices that don't have one yet: once a day per device on the
 * schedule (hourly for network gear, and straight away after a device restarts), or every device
 * straight away when run by hand (after SNMP was just turned on somewhere).
 */
export async function snmpDiscover({ retryAll = false }: { retryAll?: boolean } = {}): Promise<string> {
  const profiles = await db().select().from(snmpProfiles).orderBy(asc(snmpProfiles.priority), asc(snmpProfiles.id));
  if (!profiles.length) return "No SNMP profiles configured";
  const due = or(
    isNull(devices.snmpTriedAt),
    lt(devices.snmpTriedAt, ago(minutes(SNMP_RETRY_MIN))),
    and(or(inArray(devices.kind, SNMP_INFRA_KINDS), sql`'unifi' = any(${devices.sources})`), lt(devices.snmpTriedAt, ago(minutes(SNMP_INFRA_RETRY_MIN)))),
    // Restarted since the last try (uptime from UniFi or an earlier poll): often how a new SNMP setting is applied.
    and(isNotNull(devices.uptimeSec), sql`${devices.snmpTriedAt} < now() - make_interval(secs => ${devices.uptimeSec})`),
  );
  // Devices whose type isn't monitored are tried too: SNMP is often what shows a device is a switch
  // or a server. Only MACs a person hid are left alone.
  const candidates = await db()
    .select()
    .from(devices)
    .where(and(isNull(devices.snmpProfileId), isNull(devices.mergedIntoId), eq(devices.status, "up"), notHiddenByMac, retryAll ? undefined : due));

  let found = 0;
  await mapLimit(candidates, 16, async (d) => {
    let answered = false;
    for (const p of profiles) {
      try {
        const sys = await getSystem(d.ip, p, 1500);
        found++;
        answered = true;
        await upsertDevice(d.ip, "snmp", {
          set: { snmpProfileId: p.id, snmpPolledAt: new Date(), snmpError: null, ...sys },
          fill: { hostname: sys.sysName ? sys.sysName.toLowerCase() : undefined },
        });
        break;
      } catch {
        // try the next profile
      }
    }
    // Infrastructure that doesn't answer is worth a note on its page; most PCs never run SNMP.
    const infra = SNMP_INFRA_KINDS.includes(d.kind) || d.sources.includes("unifi");
    const note = answered
      ? {}
      : {
          snmpError: `No answer to SNMP (tried ${profiles.map((p) => p.name).join(", ")}). The device may not allow SNMP from this monitor's address, or its community or user doesn't match a profile. Tried again ${infra ? "every hour" : "once a day"}, or run SNMP discovery in Settings → SNMP to try now.`,
        };
    await db().update(devices).set({ snmpTriedAt: new Date(), ...note }).where(eq(devices.id, d.id));
  });
  // What SNMP said may make a device a type that's monitored (or not).
  if (found) await applyMonitoringRules();
  return `${candidates.length} tried · ${found} answered${retryAll ? " (retried every device)" : ""}`;
}

/** System info + interface counters for every monitored SNMP device. Computes bits/second from counter deltas. */
export async function snmpPoll(): Promise<string> {
  const rows = await db()
    .select({ d: devices, p: snmpProfiles })
    .from(devices)
    .innerJoin(snmpProfiles, eq(devices.snmpProfileId, snmpProfiles.id))
    .where(and(ne(devices.status, "down"), isNull(devices.mergedIntoId), eq(devices.monitored, true)));

  let ok = 0;
  let failed = 0;
  const addressSets: string[][] = [];
  await mapLimit(rows, 8, async ({ d, p }) => {
    try {
      const sys = await getSystem(d.ip, p, 3000);
      if (d.uptimeSec !== null && sys.uptimeSec !== null && sys.uptimeSec + 60 < d.uptimeSec) {
        await logEvent({ deviceId: d.id, label: displayName(d), type: "changed", severity: "warn", message: `${displayName(d)} restarted (SNMP uptime reset)` });
      }
      // Through upsertDevice so the type is re-inferred from what the device reports now.
      await upsertDevice(d.ip, "snmp", { set: { ...sys, snmpPolledAt: new Date(), snmpError: null } });
      await pollInterfaces(d, p);
      // Health is extra: a device that answers the system group but times out on a big table
      // still counts as polled.
      await pollHealth({ ...d, sysObjectId: sys.sysObjectId || d.sysObjectId }, p).catch((err) => console.error(`[poller] health ${d.ip}:`, (err as Error).message));
      addressSets.push(await fillOwnMacs(d, p));
      ok++;
    } catch (err) {
      failed++;
      await db()
        .update(devices)
        .set({ snmpError: (err as Error).message.slice(0, 300) })
        .where(eq(devices.id, d.id));
    }
  });
  // One at a time, after polling: two addresses of the same box are often polled in parallel.
  let merged = 0;
  for (const ips of addressSets) merged += await mergeAddresses(ips);
  await fillVendors();
  return `${rows.length} devices · ${ok} ok · ${failed} failed${merged ? ` · ${merged} addresses merged into their device` : ""}`;
}

/**
 * Fills the device's own MAC from the interface each of its addresses lives on, and returns those
 * addresses for merging. Covers devices that
 * are never in anyone's ARP table as seen from here (a gateway across Docker NAT), and the other
 * addresses of the same box (a firewall's VLAN interfaces).
 */
async function fillOwnMacs(d: Device, p: typeof snmpProfiles.$inferSelect): Promise<string[]> {
  const own = await getOwnAddresses(d.ip, p).catch(() => []);
  if (!own.length) return [];
  const macByIf = new Map((await db().select({ ifIndex: interfaces.ifIndex, mac: interfaces.mac }).from(interfaces).where(eq(interfaces.deviceId, d.id))).map((i) => [i.ifIndex, i.mac]));
  for (const a of own) {
    const mac = macByIf.get(a.ifIndex);
    if (mac) await db().update(devices).set({ mac }).where(and(eq(devices.ip, a.ip), isNull(devices.mac)));
  }
  // The same box seen at several addresses (a firewall's VLAN interfaces) becomes one device.
  return [d.ip, ...own.map((a) => a.ip)];
}

async function pollInterfaces(d: Device, p: typeof snmpProfiles.$inferSelect) {
  const now = new Date();
  // Ports the hardware doesn't have (empty stack positions) are dropped, and deleted below if stored.
  const rows = (await getInterfaces(d.ip, p)).filter((r) => r.present);
  const prev = new Map((await db().select().from(interfaces).where(eq(interfaces.deviceId, d.id))).map((i) => [i.ifIndex, i]));
  const samples: (typeof interfaceSamples.$inferInsert)[] = [];

  for (const r of rows) {
    const old = prev.get(r.ifIndex);
    const rate = (cur: number | null, before: number | null | undefined): number | null => {
      if (!old?.polledAt || cur === null || before === null || before === undefined) return null;
      const secs = (now.getTime() - old.polledAt.getTime()) / 1000;
      if (secs <= 0 || secs > 3600) return null;
      let delta = cur - before;
      if (delta < 0) {
        if (r.hc) return null; // counter reset (reboot)
        delta += 2 ** 32; // 32-bit wrap
      }
      return (delta * 8) / secs;
    };
    const values = {
      name: r.name,
      alias: r.alias,
      descr: r.descr,
      type: r.type,
      speedMbps: r.speedMbps,
      mac: r.mac,
      adminUp: r.adminUp,
      operUp: r.operUp,
      inOctets: r.inOctets,
      outOctets: r.outOctets,
      inErrors: r.inErrors,
      outErrors: r.outErrors,
      inDiscards: r.inDiscards,
      outDiscards: r.outDiscards,
      inPkts: r.inPkts,
      outPkts: r.outPkts,
      lastChange: r.lastChange,
      duplex: r.duplex,
      inBps: rate(r.inOctets, old?.inOctets),
      outBps: rate(r.outOctets, old?.outOctets),
      polledAt: now,
    };
    const alerts = interfaceAlerts(old, values, now);
    Object.assign(values, alerts.state);
    let id: number;
    if (old) {
      await db().update(interfaces).set(values).where(eq(interfaces.id, old.id));
      id = old.id;
      prev.delete(r.ifIndex);
    } else {
      const ins = await db()
        .insert(interfaces)
        .values({ ...values, deviceId: d.id, ifIndex: r.ifIndex })
        .returning({ id: interfaces.id });
      id = ins[0]!.id;
    }
    if (values.inBps !== null || values.outBps !== null) samples.push({ interfaceId: id, at: now, inBps: values.inBps, outBps: values.outBps });
    for (const e of alerts.events) await logEvent({ deviceId: d.id, label: displayName(d), type: "interface", severity: e.severity, message: e.message, href: `/devices/${d.id}?if=${id}#traffic` });
  }
  // Interfaces that disappeared (removed module, deleted VLAN interface).
  if (prev.size) await db().delete(interfaces).where(inArray(interfaces.id, [...prev.values()].map((i) => i.id)));
  if (samples.length) await db().insert(interfaceSamples).values(samples);
}

const STATUS_WORDS: Record<MetricStatus, string> = { ok: "back to normal", warn: "needs attention", bad: "has a problem", unknown: "no longer reporting" };

/** Words for an event about one reading: "Disk 5 (WD Elements 25A2): health is Abnormal". */
function describeReading(r: Reading): string {
  // UPS and printer readings carry their own words ("On battery", "Paper jam"); levels say what's left.
  if (r.group === "ups" || r.group === "printer" || r.group === "supply") {
    const v = r.value === null ? "" : r.unit === "%" ? `${Math.round(r.value)}%${r.group === "supply" ? (r.detail === "waste" ? " full" : " left") : ""}` : r.unit === "min" ? `${Math.round(r.value)} min` : "";
    const what = r.group === "ups" ? `UPS ${r.label.toLowerCase()}` : r.label;
    const words = r.key === "ups:alarms" ? (r.status === "ok" ? "cleared" : r.statusText) : r.unit ? v : r.statusText;
    return `${what}: ${words || STATUS_WORDS[r.status]}${r.status === "ok" && r.unit ? " (back to normal)" : ""}`;
  }
  const what = r.group === "temperature" ? `${r.label} temperature` : r.label;
  const sub = r.group === "disk" && r.detail ? ` (${r.detail.split(" · ")[0]})` : "";
  const reasons: string[] = [];
  if (r.statusText && !/^(good|ready)$/i.test(r.statusText)) reasons.push(r.group === "disk" ? `health is ${r.statusText}` : `state is ${r.statusText}`);
  if (r.value !== null && r.status !== "ok") {
    if (r.unit === "%") reasons.push(`${Math.round(r.value)}% full`);
    else if (r.unit === "C") reasons.push(`${Math.round(r.value)} °C`);
    else if (r.unit === "rpm" && r.value === 0) reasons.push("not spinning");
  }
  return `${what}${sub}: ${r.status === "ok" ? STATUS_WORDS.ok : reasons.join(", ") || STATUS_WORDS[r.status]}`;
}

/** Health readings (CPU, memory, disks, volumes…): latest values, history, and events on status changes. */
async function pollHealth(d: Device, p: typeof snmpProfiles.$inferSelect) {
  const now = new Date();
  const stored = await db().select().from(deviceMetrics).where(eq(deviceMetrics.deviceId, d.id));
  const prev = new Map(stored.map((m) => [m.key, m]));
  const readings = await collectHealth(d.ip, p, d.sysObjectId, new Map(stored.map((m) => [m.key, m.status])));
  const samples: (typeof metricSamples.$inferInsert)[] = [];
  const seen = new Set<string>();

  for (const r of readings) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    const old = prev.get(r.key);
    const values = {
      group: r.group,
      label: r.label,
      detail: r.detail ?? "",
      value: r.value,
      unit: r.unit ?? null,
      used: r.used ?? null,
      total: r.total ?? null,
      status: r.status,
      statusText: r.statusText ?? "",
      polledAt: now,
    };
    let id: number;
    if (old) {
      await db().update(deviceMetrics).set(values).where(eq(deviceMetrics.id, old.id));
      id = old.id;
    } else {
      id = (await db().insert(deviceMetrics).values({ ...values, deviceId: d.id, key: r.key }).returning({ id: deviceMetrics.id }))[0]!.id;
    }
    if (r.value !== null) samples.push({ metricId: id, at: now, value: r.value });

    // An event when something that matters changes state, or shows up already in trouble.
    const was = old?.status ?? "ok";
    if (ALERT_GROUPS.has(r.group) && r.status !== "unknown" && r.status !== was && !(was === "unknown" && r.status === "ok")) {
      await logEvent({ deviceId: d.id, label: displayName(d), type: "health", severity: r.status === "ok" ? "ok" : r.status, message: describeReading(r) });
    }
  }
  // Readings the device no longer reports (a removed disk, a deleted volume).
  const gone = stored.filter((m) => !seen.has(m.key));
  if (gone.length) await db().delete(deviceMetrics).where(inArray(deviceMetrics.id, gone.map((m) => m.id)));
  if (samples.length) await db().insert(metricSamples).values(samples);
}

/**
 * Forwarding tables (which MAC is on which switch port) and ARP tables (IP → MAC). This is discovery,
 * so it reads unmonitored switches and routers too, but not MACs a person hid.
 */
export async function snmpTables(): Promise<string> {
  const rows = await db()
    .select({ d: devices, p: snmpProfiles })
    .from(devices)
    .innerJoin(snmpProfiles, eq(devices.snmpProfileId, snmpProfiles.id))
    .where(and(ne(devices.status, "down"), isNull(devices.mergedIntoId), notHiddenByMac));

  let macs = 0;
  let arpFilled = 0;
  for (const { d, p } of rows) {
    // ARP: fill in MACs for devices on other subnets (the monitor can only ARP its own).
    try {
      const arp = await getArp(d.ip, p);
      await recordSightings(`arp:${d.id}`, arp);
      for (const a of arp) {
        const res = await db()
          .update(devices)
          .set({ mac: a.mac })
          .where(and(eq(devices.ip, a.ip), isNull(devices.mac)))
          .returning({ id: devices.id });
        arpFilled += res.length;
      }
    } catch {
      // not every device exposes ARP
    }
    if (d.kind !== "switch") continue;
    try {
      const fdb = await getFdb(d.ip, p);
      const ports = new Map((await db().select({ ifIndex: interfaces.ifIndex, name: interfaces.name }).from(interfaces).where(eq(interfaces.deviceId, d.id))).map((i) => [i.ifIndex, i.name]));
      await db().delete(fdbEntries).where(eq(fdbEntries.switchDeviceId, d.id));
      if (fdb.length) {
        await db()
          .insert(fdbEntries)
          .values(fdb.map((f) => ({ switchDeviceId: d.id, mac: f.mac, vlan: f.vlan, ifIndex: f.ifIndex, port: f.ifIndex !== null ? (ports.get(f.ifIndex) ?? `if${f.ifIndex}`) : null })));
      }
      macs += fdb.length;
    } catch (err) {
      await db()
        .update(devices)
        .set({ snmpError: `Forwarding table: ${(err as Error).message}`.slice(0, 300) })
        .where(eq(devices.id, d.id));
    }
  }
  await fillVendors();
  await applyMonitoringRules();
  const located = await locateFromFdb();
  return `${rows.length} devices · ${macs} MACs learned · ${arpFilled} MACs filled from ARP · ${located} devices located`;
}

/** Vendors for MACs learned from ARP and interface tables, and a type guess for devices still "unknown". */
async function fillVendors() {
  const list = await db()
    .select()
    .from(devices)
    .where(and(isNotNull(devices.mac), or(isNull(devices.vendor), and(eq(devices.kind, "unknown"), eq(devices.kindLocked, false)))));
  for (const d of list) {
    const vendor = d.vendor ?? vendorFromMac(d.mac);
    const kind = d.kind === "unknown" && !d.kindLocked ? inferKind({ ...d, vendor }) : null;
    if (vendor === d.vendor && !kind) continue;
    await db()
      .update(devices)
      .set({ ...(vendor !== d.vendor ? { vendor } : {}), ...(kind ? { kind } : {}) })
      .where(eq(devices.id, d.id));
  }
}

/**
 * Picks each device's access port: of all the ports its MAC was learned on, the one with the fewest
 * MACs (uplinks and trunks learn everything). UniFi's own answer wins when it's fresh.
 */
async function locateFromFdb(): Promise<number> {
  const entries = await db().select().from(fdbEntries);
  const perPort = new Map<string, number>();
  for (const e of entries) {
    const key = `${e.switchDeviceId}:${e.ifIndex}`;
    perPort.set(key, (perPort.get(key) ?? 0) + 1);
  }
  const best = new Map<string, (typeof entries)[number]>();
  for (const e of entries) {
    const cur = best.get(e.mac);
    const n = perPort.get(`${e.switchDeviceId}:${e.ifIndex}`) ?? 0;
    if (!cur || n < (perPort.get(`${cur.switchDeviceId}:${cur.ifIndex}`) ?? 0)) best.set(e.mac, e);
  }
  const list = await db()
    .select({ id: devices.id, mac: devices.mac, uplinkSeenAt: devices.uplinkSeenAt, uplinkDeviceId: devices.uplinkDeviceId, uplinkPort: devices.uplinkPort, sources: devices.sources })
    .from(devices)
    .where(isNotNull(devices.mac));
  let n = 0;
  for (const d of list) {
    const e = best.get(d.mac!);
    if (!e || e.switchDeviceId === d.id) continue;
    if (d.uplinkDeviceId === e.switchDeviceId && d.uplinkPort === e.port) continue;
    // UniFi-reported locations (an AP for Wi-Fi clients) are refreshed every few minutes; don't
    // overwrite a fresh one. A place this switch gave it earlier is always refreshed (a renamed port).
    if (d.sources.includes("unifi") && d.uplinkDeviceId !== e.switchDeviceId && d.uplinkSeenAt && Date.now() - d.uplinkSeenAt.getTime() < minutes(60)) continue;
    await db()
      .update(devices)
      .set({ uplinkDeviceId: e.switchDeviceId, uplinkPort: e.port, uplinkSeenAt: new Date() })
      .where(eq(devices.id, d.id));
    n++;
  }
  return n;
}

/* ------------------------------------------------------------------ */
/* UniFi                                                                */
/* ------------------------------------------------------------------ */

export async function unifiSync(): Promise<string> {
  const { devices: uDevices, clients } = await fetchUnifi();
  const now = new Date();
  let created = 0;

  for (const u of uDevices) {
    if (!u.ip) continue;
    const r = await upsertDevice(u.ip, "unifi", {
      fill: { hostname: u.name, mac: u.mac },
      set: { model: u.model, firmware: u.firmware, unifiId: u.id, unifiState: u.state, unifiClients: u.clients, unifiSeenAt: now, unifiKind: u.kind, ...(u.uptimeSec ? { uptimeSec: u.uptimeSec } : {}) },
    });
    if (r.created) created++;
  }

  await recordSightings("unifi", clients.map((c) => ({ ip: c.ip ?? "", mac: c.mac })));

  // Clients enrich devices we already know about (MAC, name, which AP / switch port).
  const known = await db().select({ id: devices.id, ip: devices.ip, mac: devices.mac }).from(devices);
  const byIp = new Map(known.map((d) => [d.ip, d]));
  const byMac = new Map(known.filter((d) => d.mac).map((d) => [d.mac!, d.id]));
  const byUnifiId = new Map(
    (await db().select({ id: devices.id, unifiId: devices.unifiId }).from(devices).where(isNotNull(devices.unifiId))).map((d) => [d.unifiId!, d.id]),
  );
  let enriched = 0;
  for (const c of clients) {
    const d = c.ip ? byIp.get(c.ip) : undefined;
    if (!d) continue;
    const uplinkId = (c.uplinkMac && byMac.get(c.uplinkMac)) || (c.uplinkDeviceId && byUnifiId.get(c.uplinkDeviceId)) || null;
    await upsertDevice(d.ip, "unifi", {
      fill: { mac: c.mac, hostname: c.hostname, vendor: c.vendor },
      set: uplinkId ? { uplinkDeviceId: uplinkId, uplinkPort: c.wired ? c.uplinkPort : "Wi-Fi", uplinkSeenAt: now } : {},
    });
    enriched++;
  }
  await applyMonitoringRules();
  return `${uDevices.length} UniFi devices (${created} new) · ${clients.length} clients · ${enriched} matched to known devices`;
}

/* ------------------------------------------------------------------ */
/* Active Directory                                                     */
/* ------------------------------------------------------------------ */

export async function adSync(): Promise<string> {
  const started = new Date();
  const computers = await fetchComputers();
  const staleBefore = ago(config.ad.staleDays * 24 * 60 * 60_000);
  let resolved = 0;
  let stale = 0;
  let created = 0;

  await mapLimit(computers, 16, async (c) => {
    if (c.lastLogonAt && c.lastLogonAt < staleBefore) {
      stale++;
      return;
    }
    const ip = await forwardLookup(c.dnsHostName ?? c.name);
    if (!ip) return;
    resolved++;
    // Same computer at a new address: move the AD link instead of leaving it on the old IP.
    const moved = await db()
      .update(devices)
      .set({ adDn: null, adSeenAt: null, sources: sql`array_remove(${devices.sources}, 'ad')` })
      .where(and(eq(devices.adDn, c.dn), ne(devices.ip, ip)))
      .returning({ id: devices.id, ip: devices.ip });
    const r = await upsertDevice(ip, "ad", {
      fill: { hostname: c.dnsHostName ?? c.name.toLowerCase(), notes: c.description ?? undefined },
      set: { os: [c.os, c.osVersion].filter(Boolean).join(" ") || null, adDn: c.dn, adSeenAt: started, adLastLogonAt: c.lastLogonAt },
    });
    if (r.created) created++;
    for (const m of moved) {
      await logEvent({ deviceId: r.id, label: c.name, type: "changed", severity: "warn", message: `${c.name} moved from ${m.ip} to ${ip} (DNS)` });
    }
  });

  // Computers that are gone from AD (deleted, disabled or filtered out).
  const gone = await db()
    .select()
    .from(devices)
    .where(and(isNotNull(devices.adDn), or(isNull(devices.adSeenAt), lt(devices.adSeenAt, started))));
  for (const d of gone) {
    await removeSource(d.id, "ad");
    await db().update(devices).set({ adDn: null }).where(eq(devices.id, d.id));
    await logEvent({ deviceId: d.id, label: displayName(d), type: "changed", severity: "warn", message: `${displayName(d)} is no longer in Active Directory` });
  }

  await applyMonitoringRules();
  return `${computers.length} computers · ${resolved} resolved in DNS · ${created} new · ${stale} stale skipped · ${gone.length} removed`;
}

/* ------------------------------------------------------------------ */
/* Housekeeping                                                         */
/* ------------------------------------------------------------------ */

export async function prune(): Promise<string> {
  const keep = ago(config.retentionDays * 24 * 60 * 60_000);
  await db().delete(pingSamples).where(lt(pingSamples.at, keep));
  await db().delete(interfaceSamples).where(lt(interfaceSamples.at, keep));
  await db().delete(metricSamples).where(lt(metricSamples.at, keep));
  await db().delete(internetSamples).where(lt(internetSamples.at, keep));
  await db().delete(serviceSamples).where(lt(serviceSamples.at, keep));
  await pruneAddressHistory();
  await pruneOutages();
  await pruneLogs();
  await db().delete(internetOutages).where(lt(internetOutages.startedAt, ago(365 * 24 * 60 * 60_000)));
  await db()
    .delete(events)
    .where(lt(events.at, ago(Math.max(90, config.retentionDays) * 24 * 60 * 60_000)));

  let removed = 0;
  if (config.autoRemoveDays > 0) {
    const cutoff = ago(config.autoRemoveDays * 24 * 60 * 60_000);
    const old = await db()
      .select()
      .from(devices)
      .where(or(lt(devices.lastSeenAt, cutoff), and(isNull(devices.lastSeenAt), lt(devices.firstSeenAt, cutoff))));
    for (const d of old) {
      if (d.sources.includes("manual")) continue; // added by hand: a person removes it
      await db().delete(devices).where(eq(devices.id, d.id));
      await logEvent({ label: displayName(d), type: "changed", severity: "info", message: `${displayName(d)} (${d.ip}) removed: not seen for ${config.autoRemoveDays} days` });
      removed++;
    }
    if (removed) await releaseOrphanAddresses();
  }
  return `Samples older than ${config.retentionDays} days pruned · ${removed} stale devices removed`;
}


/* ------------------------------ Configuration backups ------------------------------ */

/** Backs up every device that has backups turned on, two at a time. */
export async function configBackupAll(): Promise<string> {
  const rows = await db().select({ deviceId: deviceSsh.deviceId }).from(deviceSsh).where(eq(deviceSsh.backupEnabled, true));
  if (!rows.length) return "No devices have backups turned on";
  let changed = 0;
  let same = 0;
  const failed: string[] = [];
  const queue = [...rows];
  await Promise.all(
    [0, 1].map(async () => {
      for (let r = queue.shift(); r; r = queue.shift()) {
        const res = await backupDevice(r.deviceId).catch((err: Error) => ({ ok: false, message: err.message, changed: false }));
        if (!res.ok) failed.push(String(r.deviceId));
        else if (res.changed) changed++;
        else same++;
      }
    }),
  );
  const parts = [`${rows.length} device${rows.length === 1 ? "" : "s"}`, `${changed} changed`, `${same} unchanged`];
  if (failed.length) parts.push(`${failed.length} failed (see each device's page)`);
  if (failed.length === rows.length) throw new Error(parts.join(" · "));
  return parts.join(" · ");
}
