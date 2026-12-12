/**
 * SNMP health collectors: what a device reports about itself beyond its interfaces.
 *
 * - HOST-RESOURCES-MIB (any Linux-based box: NAS, firewall, access points): CPU load per core,
 *   memory, swap and file systems.
 * - UCD-SNMP-MIB: memory, for agents without hrStorage (UniFi access points).
 * - QNAP (enterprise 55062, QTS 5+; 24681 on older firmware): disks with health and temperature,
 *   RAID groups, volumes, fans and the system temperature.
 *
 * - UPS-MIB (RFC 1628), or APC PowerNet-MIB: power source, battery charge and runtime, load,
 *   battery replacement and alarms.
 * - Printer-MIB and HOST-RESOURCES printers: toner, ink, drum and waste levels; jams, paper, doors.
 *
 * Each collector returns readings; jobs.ts stores them, keeps history and logs status changes.
 * A collector the device doesn't implement costs one request and returns nothing.
 */
import type { MetricGroup, MetricStatus, MetricUnit } from "@/db/schema";
import { get, text, toNumber, walk, withSession, type Credentials, type Session } from "./snmp";

export type Reading = {
  key: string;
  group: MetricGroup;
  label: string;
  detail?: string;
  value: number | null;
  unit?: MetricUnit;
  used?: number | null;
  total?: number | null;
  status: MetricStatus;
  statusText?: string;
};

/** Groups worth an event when their status changes. CPU and memory swing too much to alert on. */
export const ALERT_GROUPS: ReadonlySet<MetricGroup> = new Set(["filesystem", "disk", "raid", "volume", "fan", "temperature", "ups", "supply", "printer"]);

/* ------------------------------ Thresholds ------------------------------ */

const WORSE: Record<MetricStatus, number> = { unknown: 0, ok: 1, warn: 2, bad: 3 };
export const worst = (...st: MetricStatus[]): MetricStatus => st.reduce((a, b) => (WORSE[b] > WORSE[a] ? b : a), "unknown");

/**
 * warn/bad above two limits. Once raised, a status only clears `margin` below its limit, so a
 * reading hovering at a limit doesn't log an event every poll.
 */
export function level(v: number | null, warn: number, bad: number, prev: MetricStatus | undefined, margin: number): MetricStatus {
  if (v === null) return "unknown";
  if (v >= bad || (prev === "bad" && v > bad - margin)) return "bad";
  if (v >= warn || ((prev === "warn" || prev === "bad") && v > warn - margin)) return "warn";
  return "ok";
}

const LIMITS = {
  /** Percent used. */
  space: { warn: 90, bad: 95, margin: 2 },
  /** Hard drives are rated to about 60 °C; most run 30–45. */
  diskTemp: { warn: 50, bad: 60, margin: 3 },
  systemTemp: { warn: 60, bad: 70, margin: 3 },
} as const;

/** What a device's own state words mean. Anything unrecognised counts as a problem. */
function stateStatus(s: string, good: RegExp, busy: RegExp = /rebuild|resync|sync|migrat|expand|initiali|check/i): MetricStatus {
  if (!s) return "unknown";
  if (good.test(s)) return "ok";
  if (busy.test(s) || /warn/i.test(s)) return "warn";
  return "bad";
}

/* ------------------------------ Helpers ------------------------------ */

type Row = Record<string, unknown>;

/** Walks several columns of one table: index → { column: value }. */
async function table(s: Session, base: string, cols: Record<string, number>): Promise<Map<string, Row>> {
  const rows = new Map<string, Row>();
  for (const [name, col] of Object.entries(cols)) {
    for (const [idx, v] of await walk(s, `${base}.${col}`)) {
      const r = rows.get(idx) ?? {};
      r[name] = v;
      rows.set(idx, r);
    }
  }
  return rows;
}

const num = (v: unknown) => toNumber(v);
const pct = (used: number | null, total: number | null) => (used !== null && total ? Math.min(100, (used / total) * 100) : null);
/** QNAP reports -1 (or 0 for empty enclosures) when there's no reading. */
const temp = (v: unknown) => {
  const n = num(v);
  return n !== null && n > 0 && n < 150 ? n : null;
};

/* ------------------------------ HOST-RESOURCES + UCD ------------------------------ */

const HR = {
  processorLoad: "1.3.6.1.2.1.25.3.3.1.2",
  storage: "1.3.6.1.2.1.25.2.3.1",
  typeRam: "1.3.6.1.2.1.25.2.1.2",
  typeVirtual: "1.3.6.1.2.1.25.2.1.3",
  typeFixedDisk: "1.3.6.1.2.1.25.2.1.4",
};
const UCD_MEM = { total: "1.3.6.1.4.1.2021.4.5.0", avail: "1.3.6.1.4.1.2021.4.6.0", buffer: "1.3.6.1.4.1.2021.4.14.0", cached: "1.3.6.1.4.1.2021.4.15.0" };

/** Mount points that aren't real storage (kernel, snapshots, scratch). */
const PSEUDO_FS = /^\/(proc|sys|dev|run|tmp|mnt\/snapshot)(\/|$)|cgroup/;

async function hostResources(s: Session, prev: Map<string, MetricStatus>, opts: { filesystems: boolean }): Promise<Reading[]> {
  const out: Reading[] = [];
  const loads = (await walk(s, HR.processorLoad)).map(([, v]) => num(v)).filter((n): n is number => n !== null);
  if (loads.length) {
    const avg = loads.reduce((a, b) => a + b, 0) / loads.length;
    out.push({ key: "cpu", group: "cpu", label: "CPU", detail: `${loads.length} core${loads.length === 1 ? "" : "s"}`, value: avg, unit: "%", status: "ok" });
  }

  const storage = await table(s, HR.storage, { type: 2, descr: 3, units: 4, size: 5, used: 6 });
  const rows = [...storage.values()].map((r) => {
    const units = num(r.units) ?? 1;
    const size = num(r.size);
    const used = num(r.used);
    return { type: text(r.type).replace(/^\./, ""), descr: text(r.descr), total: size === null ? null : size * units, used: used === null ? null : used * units };
  });
  const byDescr = (re: RegExp) => rows.find((r) => re.test(r.descr));

  const ram = rows.find((r) => r.type === HR.typeRam);
  if (ram?.total) {
    // "Physical memory" used includes buffers and cache; net-snmp's "Available memory" row (or the
    // buffers and cache rows) give what programs actually use.
    const avail = byDescr(/^available memory$/i)?.total ?? null;
    const reclaim = (byDescr(/^memory buffers$/i)?.used ?? 0) + (byDescr(/^cached memory$/i)?.used ?? 0);
    const used = avail !== null ? ram.total - avail : Math.max(0, (ram.used ?? 0) - reclaim);
    out.push({ key: "memory", group: "memory", label: "Memory", value: pct(used, ram.total), unit: "%", used, total: ram.total, status: "ok" });
  } else {
    const [t, a, b, c] = await get(s, [UCD_MEM.total, UCD_MEM.avail, UCD_MEM.buffer, UCD_MEM.cached]).catch(() => []);
    const total = num(t?.value);
    if (total) {
      const used = Math.max(0, total - (num(a?.value) ?? 0) - (num(b?.value) ?? 0) - (num(c?.value) ?? 0)) * 1024;
      out.push({ key: "memory", group: "memory", label: "Memory", value: pct(used, total * 1024), unit: "%", used, total: total * 1024, status: "ok" });
    }
  }

  const swap = byDescr(/^swap space$/i);
  if (swap?.total) out.push({ key: "swap", group: "swap", label: "Swap", value: pct(swap.used, swap.total), unit: "%", used: swap.used, total: swap.total, status: "ok" });

  if (opts.filesystems) {
    const seen = new Set<string>();
    const fs = rows
      .filter((r) => r.type === HR.typeFixedDisk && r.total !== null && r.total >= 1024 ** 3 && !PSEUDO_FS.test(r.descr))
      .sort((a, b) => (b.total ?? 0) - (a.total ?? 0))
      .filter((r) => !seen.has(r.descr) && seen.add(r.descr))
      .slice(0, 8);
    for (const f of fs) {
      const key = `fs:${f.descr}`;
      const v = pct(f.used, f.total);
      out.push({ key, group: "filesystem", label: f.descr, value: v, unit: "%", used: f.used, total: f.total, status: level(v, LIMITS.space.warn, LIMITS.space.bad, prev.get(key), LIMITS.space.margin) });
    }
  }
  return out;
}

/* ------------------------------ QNAP ------------------------------ */

const QNAP = "1.3.6.1.4.1.55062.1";
const QNAP_OLD = "1.3.6.1.4.1.24681.1";

async function qnap(s: Session, prev: Map<string, MetricStatus>): Promise<Reading[]> {
  const out: Reading[] = [];
  const disks = await table(s, `${QNAP}.10.2.1`, { slot: 2, model: 4, serial: 5, health: 7, temp: 8, capacity: 9 });
  if (!disks.size) return qnapLegacy(s, prev);

  for (const [idx, d] of disks) {
    const serial = text(d.serial);
    const key = `disk:${serial || idx}`;
    const health = text(d.health);
    const t = temp(d.temp);
    out.push({
      key,
      group: "disk",
      label: `Disk ${idx}`,
      detail: [text(d.model).replace(/\s*\((SATA|SAS|NL-SAS|NVMe|USB)\)$/i, ""), serial].filter(Boolean).join(" · "),
      value: t,
      unit: "C",
      total: num(d.capacity),
      statusText: health,
      status: worst(stateStatus(health, /^good$/i, /warn/i), level(t, LIMITS.diskTemp.warn, LIMITS.diskTemp.bad, prev.get(key), LIMITS.diskTemp.margin)),
    });
  }

  for (const [, r] of await table(s, `${QNAP}.10.5.1`, { name: 3, state: 4, capacity: 5, level: 7 })) {
    const name = text(r.name);
    const lvl = text(r.level);
    const state = text(r.state);
    out.push({
      key: `raid:${name}`,
      group: "raid",
      label: name.replace(/^\/dev\//, ""),
      detail: lvl ? (/^\d+$/.test(lvl) ? `RAID ${lvl}` : lvl) : "",
      value: null,
      total: num(r.capacity),
      statusText: state,
      status: stateStatus(state, /^ready$/i),
    });
  }

  // Volume sizes are in KB.
  for (const [idx, r] of await table(s, `${QNAP}.10.9.1`, { capacity: 3, free: 4, state: 5, name: 8 })) {
    const name = text(r.name) || `Volume ${idx}`;
    const key = `volume:${name}`;
    const total = (num(r.capacity) ?? 0) * 1024 || null;
    const free = num(r.free);
    const used = total !== null && free !== null ? total - free * 1024 : null;
    const v = pct(used, total);
    const state = text(r.state);
    out.push({ key, group: "volume", label: name, value: v, unit: "%", used, total, statusText: state, status: worst(stateStatus(state, /^ready$/i), level(v, LIMITS.space.warn, LIMITS.space.bad, prev.get(key), LIMITS.space.margin)) });
  }

  for (const [idx, r] of await table(s, `${QNAP}.12.9.1`, { name: 2, rpm: 3 })) out.push(fan(text(r.name) || `Fan ${idx}`, num(r.rpm)));

  // Enclosure 1 is the NAS itself; expansion units and USB "enclosures" report 0.
  for (const [idx, r] of await table(s, `${QNAP}.10.34.1`, { model: 3, temp: 7 })) {
    const t = temp(r.temp);
    if (t === null) continue;
    const key = idx === "1" ? "temp:system" : `temp:enclosure${idx}`;
    out.push({ key, group: "temperature", label: idx === "1" ? "System" : text(r.model) || `Enclosure ${idx}`, value: t, unit: "C", status: level(t, LIMITS.systemTemp.warn, LIMITS.systemTemp.bad, prev.get(key), LIMITS.systemTemp.margin) });
  }
  return out;
}

/** Older QTS (4.x): the "Ex" tables of the 24681 tree. No RAID table there. */
async function qnapLegacy(s: Session, prev: Map<string, MetricStatus>): Promise<Reading[]> {
  const out: Reading[] = [];
  for (const [idx, d] of await table(s, `${QNAP_OLD}.3.11.1`, { name: 2, temp: 3, model: 5, capacity: 6, smart: 7 })) {
    const key = `disk:${idx}`;
    const t = temp(d.temp);
    const health = text(d.smart);
    out.push({
      key,
      group: "disk",
      label: text(d.name) || `Disk ${idx}`,
      detail: text(d.model),
      value: t,
      unit: "C",
      total: num(d.capacity),
      statusText: health,
      status: worst(stateStatus(health, /^good$/i, /warn/i), level(t, LIMITS.diskTemp.warn, LIMITS.diskTemp.bad, prev.get(key), LIMITS.diskTemp.margin)),
    });
  }
  for (const [idx, r] of await table(s, `${QNAP_OLD}.3.17.1`, { name: 2, capacity: 4, free: 5, state: 6 })) {
    const name = text(r.name).replace(/^\[Volume (.+?),.*\]$/, "$1") || `Volume ${idx}`;
    const key = `volume:${name}`;
    const total = (num(r.capacity) ?? 0) * 1024 || null;
    const free = num(r.free);
    const used = total !== null && free !== null ? total - free * 1024 : null;
    const v = pct(used, total);
    const state = text(r.state);
    out.push({ key, group: "volume", label: name, value: v, unit: "%", used, total, statusText: state, status: worst(stateStatus(state, /^ready$/i), level(v, LIMITS.space.warn, LIMITS.space.bad, prev.get(key), LIMITS.space.margin)) });
  }
  for (const [idx, r] of await table(s, `${QNAP_OLD}.3.15.1`, { name: 2, rpm: 3 })) out.push(fan(text(r.name) || `Fan ${idx}`, num(r.rpm)));
  return out;
}

function fan(name: string, rpm: number | null): Reading {
  return { key: `fan:${name}`, group: "fan", label: name, value: rpm, unit: "rpm", status: rpm === null ? "unknown" : rpm > 0 ? "ok" : "warn", statusText: rpm === 0 ? "Stopped" : "" };
}

/* ------------------------------ UPS ------------------------------ */

/** UPS-MIB (RFC 1628). */
const UPS = {
  batteryStatus: "1.3.6.1.2.1.33.1.2.1.0",
  secondsOnBattery: "1.3.6.1.2.1.33.1.2.2.0",
  minutesRemaining: "1.3.6.1.2.1.33.1.2.3.0",
  chargeRemaining: "1.3.6.1.2.1.33.1.2.4.0",
  batteryTemp: "1.3.6.1.2.1.33.1.2.7.0",
  outputSource: "1.3.6.1.2.1.33.1.4.1.0",
  outputLoad: "1.3.6.1.2.1.33.1.4.4.1.5",
  /** upsAlarmDescr: each present alarm's OID, under upsWellKnownAlarms (1.3.6.1.2.1.33.1.6.3). */
  alarmDescr: "1.3.6.1.2.1.33.1.6.2.1.2",
};
const UPS_ALARMS: Record<number, string> = {
  1: "Battery needs replacing",
  3: "Battery low",
  4: "Battery depleted",
  5: "Temperature out of range",
  6: "Input power bad",
  7: "Output power bad",
  8: "Overloaded",
  10: "Bypass fault",
  13: "Charger failed",
  16: "Fan failed",
  17: "Fuse failed",
  18: "General fault",
  19: "Self-test failed",
  20: "Lost contact with the UPS",
  22: "Shutting down soon",
  23: "Shutting down now",
};
const UPS_SOURCE: Record<number, [string, MetricStatus]> = {
  2: ["No output", "bad"],
  3: ["On mains power", "ok"],
  4: ["On bypass", "warn"],
  5: ["On battery", "bad"],
  6: ["Boosting low mains", "ok"],
  7: ["Trimming high mains", "ok"],
};

/** APC PowerNet-MIB: APC cards often have RFC 1628 turned off. */
const APC = {
  batteryStatus: "1.3.6.1.4.1.318.1.1.1.2.1.1.0",
  capacity: "1.3.6.1.4.1.318.1.1.1.2.2.1.0",
  temperature: "1.3.6.1.4.1.318.1.1.1.2.2.2.0",
  runtime: "1.3.6.1.4.1.318.1.1.1.2.2.3.0",
  replace: "1.3.6.1.4.1.318.1.1.1.2.2.4.0",
  outputStatus: "1.3.6.1.4.1.318.1.1.1.4.1.1.0",
  load: "1.3.6.1.4.1.318.1.1.1.4.2.3.0",
};
const APC_OUTPUT: Record<number, [string, MetricStatus]> = {
  2: ["On mains power", "ok"],
  3: ["On battery", "bad"],
  4: ["Boosting low mains", "ok"],
  5: ["Sleeping", "warn"],
  6: ["On bypass", "warn"],
  7: ["Output off", "bad"],
  8: ["Restarting", "warn"],
  9: ["On bypass", "warn"],
  10: ["On bypass (hardware failure)", "bad"],
  11: ["Sleeping until power returns", "bad"],
  12: ["Trimming high mains", "ok"],
};

const LOW_CHARGE = { warn: 50, bad: 25 };
const LOW_RUNTIME = { warn: 10, bad: 5 };
const LOAD = { warn: 80, bad: 95, margin: 3 };

/** Lower is worse: battery charge, minutes left. */
const low = (v: number | null, limits: { warn: number; bad: number }): MetricStatus => (v === null ? "unknown" : v <= limits.bad ? "bad" : v <= limits.warn ? "warn" : "ok");

type UpsValues = { source: [string, MetricStatus] | null; charge: number | null; minutes: number | null; load: number | null; temp: number | null; battery: [string, MetricStatus] | null; alarms: string[] };

function upsReadings(u: UpsValues, prev: Map<string, MetricStatus>): Reading[] {
  const out: Reading[] = [];
  if (u.source) out.push({ key: "ups:source", group: "ups", label: "Power", value: null, statusText: u.source[0], status: u.source[1] });
  if (u.charge !== null) out.push({ key: "ups:charge", group: "ups", label: "Battery charge", value: u.charge, unit: "%", status: low(u.charge, LOW_CHARGE) });
  if (u.minutes !== null) out.push({ key: "ups:runtime", group: "ups", label: "Runtime left", value: u.minutes, unit: "min", status: low(u.minutes, LOW_RUNTIME) });
  if (u.load !== null) out.push({ key: "ups:load", group: "ups", label: "Load", value: u.load, unit: "%", status: level(u.load, LOAD.warn, LOAD.bad, prev.get("ups:load"), LOAD.margin) });
  const alarms = u.alarms.filter((a) => a !== "Battery needs replacing");
  const battery: [string, MetricStatus] = u.alarms.includes("Battery needs replacing") ? ["Replace the battery", "bad"] : (u.battery ?? ["OK", "ok"]);
  out.push({ key: "ups:battery", group: "ups", label: "Battery", value: null, statusText: battery[0], status: battery[1] });
  out.push({ key: "ups:alarms", group: "ups", label: "Alarms", value: alarms.length, statusText: alarms.join(", ") || "None", status: alarms.length ? "bad" : "ok" });
  if (u.temp !== null) out.push({ key: "temp:ups-battery", group: "temperature", label: "Battery", value: u.temp, unit: "C", status: level(u.temp, 40, 50, prev.get("temp:ups-battery"), 2) });
  return out;
}

/**
 * Values of several scalars. SNMPv1 fails a whole request when one of them is missing (an older UPS
 * without a temperature probe), so then each is asked for on its own. A device that doesn't answer
 * at all gets nothing more.
 */
async function getEach(s: Session, oids: string[]): Promise<({ value?: unknown } | null)[]> {
  try {
    return await get(s, oids);
  } catch (err) {
    if ((err as Error).name === "RequestTimedOutError") return oids.map(() => null);
    const out: ({ value?: unknown } | null)[] = [];
    for (const oid of oids) out.push((await get(s, [oid]).catch(() => [null]))[0] ?? null);
    return out;
  }
}

/** Whether the device has a value at this OID: one request, whatever the SNMP version. */
const has = async (s: Session, oid: string) => num((await get(s, [oid]).catch(() => [null]))[0]?.value) !== null;

async function ups(s: Session, prev: Map<string, MetricStatus>): Promise<Reading[]> {
  const g = async (oids: string[]) => (await getEach(s, oids)).map((v) => num(v?.value));
  // Most devices aren't a UPS: ask for one value of each MIB before anything else.
  const rfc = await has(s, UPS.outputSource);
  if (!rfc && !(await has(s, APC.outputStatus))) return [];
  const [battStatus, , minutes, charge, temp, source] = await g([UPS.batteryStatus, UPS.secondsOnBattery, UPS.minutesRemaining, UPS.chargeRemaining, UPS.batteryTemp, UPS.outputSource]);
  if (rfc && source !== null && source !== undefined) {
    const loads = (await walk(s, UPS.outputLoad)).map(([, v]) => num(v)).filter((n): n is number => n !== null);
    const alarms = (await walk(s, UPS.alarmDescr))
      .map(([, v]) => /1\.3\.6\.1\.2\.1\.33\.1\.6\.3\.(\d+)$/.exec(text(v))?.[1])
      .map((n) => (n ? UPS_ALARMS[Number(n)] : undefined))
      .filter((a): a is string => Boolean(a));
    const battery: [string, MetricStatus] | null = battStatus === 3 ? ["Low", "bad"] : battStatus === 4 ? ["Depleted", "bad"] : battStatus === 2 ? ["OK", "ok"] : null;
    return upsReadings({ source: UPS_SOURCE[source] ?? null, charge: charge ?? null, minutes: minutes ?? null, load: loads.length ? Math.max(...loads) : null, temp: temp ?? null, battery, alarms }, prev);
  }
  const [aStatus, capacity, aTemp, runtime, replace, output, load] = await g([APC.batteryStatus, APC.capacity, APC.temperature, APC.runtime, APC.replace, APC.outputStatus, APC.load]);
  if (output === null || output === undefined) return [];
  const battery: [string, MetricStatus] | null = replace === 2 ? ["Replace the battery", "bad"] : aStatus === 3 ? ["Low", "bad"] : aStatus === 4 ? ["Fault", "bad"] : aStatus === 2 ? ["OK", "ok"] : null;
  return upsReadings(
    {
      source: APC_OUTPUT[output] ?? null,
      charge: capacity ?? null,
      // Runtime is in TimeTicks (hundredths of a second).
      minutes: runtime !== null && runtime !== undefined ? Math.round(runtime / 6000) : null,
      load: load ?? null,
      temp: aTemp ?? null,
      battery,
      alarms: [],
    },
    prev,
  );
}

/* ------------------------------ Printers ------------------------------ */

/** Printer-MIB prtMarkerSuppliesTable, and HOST-RESOURCES printer status. */
const PRT_SUPPLIES = "1.3.6.1.2.1.43.11.1.1";
const HR_PRINTER = { status: "1.3.6.1.2.1.25.3.5.1.1", errors: "1.3.6.1.2.1.25.3.5.1.2" };
/** prtConsoleDisplayBufferText: what the printer's own screen says. */
const PRT_DISPLAY = "1.3.6.1.2.1.43.16.5.1.2";

/** hrPrinterDetectedErrorState bits, most significant bit of the first byte first. */
const PRINTER_ERRORS: [bit: number, text: string, status: MetricStatus][] = [
  [5, "Paper jam", "bad"],
  [3, "Out of toner", "bad"],
  [7, "Service requested", "bad"],
  [6, "Offline", "bad"],
  [1, "Out of paper", "warn"],
  [4, "Door open", "warn"],
  [13, "Input tray empty", "warn"],
  [8, "Input tray missing", "warn"],
  [10, "Toner or ink missing", "warn"],
  [12, "Output tray full", "warn"],
  [9, "Output tray missing", "warn"],
  [0, "Paper low", "ok"],
  [11, "Output tray nearly full", "ok"],
  [14, "Maintenance overdue", "ok"],
];
const SUPPLY_LOW = { warn: 10, bad: 2 };
const WASTE_FULL = { warn: 90, bad: 98, margin: 2 };

/** prtGeneralConfigChanges: present on anything that implements the Printer-MIB. */
const PRT_GENERAL = "1.3.6.1.2.1.43.5.1.1.1";

async function printer(s: Session, prev: Map<string, MetricStatus>): Promise<Reading[]> {
  const out: Reading[] = [];
  // Only real printers: a Windows server lists its shared printers in HOST-RESOURCES too, and
  // most devices have neither, which costs this one request.
  if (!(await walk(s, PRT_GENERAL, 1).catch(() => [])).length) return out;
  const supplies = await table(s, PRT_SUPPLIES, { cls: 4, type: 5, descr: 6, max: 8, level: 9 });
  for (const [idx, r] of supplies) {
    const label = text(r.descr).replace(/\0/g, "").trim() || `Supply ${idx}`;
    const max = num(r.max);
    const lvl = num(r.level);
    // Receptacles (waste toner) fill up; everything else runs out.
    const waste = num(r.cls) === 4 || num(r.type) === 4;
    const key = `supply:${idx}`;
    if (lvl === null || max === null || lvl < 0 || max <= 0) {
      // -3: "some remaining", the only thing many cartridges report; -2: unknown.
      out.push({ key, group: "supply", label, detail: waste ? "waste" : "", value: null, statusText: lvl === -3 ? "Some left" : "Level unknown", status: lvl === -3 ? "ok" : "unknown" });
      continue;
    }
    const p = Math.max(0, Math.min(100, (lvl / max) * 100));
    out.push(
      waste
        ? { key, group: "supply", label, detail: "waste", value: p, unit: "%", status: level(p, WASTE_FULL.warn, WASTE_FULL.bad, prev.get(key), WASTE_FULL.margin) }
        : { key, group: "supply", label, value: p, unit: "%", status: low(p, SUPPLY_LOW) },
    );
  }
  const [[, st] = []] = await walk(s, HR_PRINTER.status);
  const [[, bits] = []] = await walk(s, HR_PRINTER.errors);
  const buf = Buffer.isBuffer(bits) ? bits : Buffer.alloc(0);
  const on = (bit: number) => Boolean(buf[bit >> 3]! & (0x80 >> (bit & 7)));
  const found = PRINTER_ERRORS.filter(([bit]) => on(bit));
  const state = num(st);
  const idle = state === 4 ? "Printing" : state === 5 ? "Warming up" : "Ready";
  const display = (await walk(s, PRT_DISPLAY).catch(() => [])).map(([, v]) => text(v).trim()).filter(Boolean).join(" · ");
  out.push({
    key: "printer:state",
    group: "printer",
    label: "Printer",
    detail: display,
    value: null,
    statusText: found.map(([, t]) => t).join(", ") || idle,
    status: worst("ok", ...found.map(([, , st]) => st)),
  });
  return out;
}

/* ------------------------------ Entry point ------------------------------ */

const isQnap = (sysObjectId: string | null) => /^\.?1\.3\.6\.1\.4\.1\.(55062|24681)(\.|$)/.test(sysObjectId ?? "");

/**
 * Every health reading the device offers. `prev` is each metric's last status, for hysteresis.
 * Throws when the device stops answering, so the caller keeps the last readings instead of
 * treating them as gone.
 */
export async function collectHealth(ip: string, p: Credentials, sysObjectId: string | null, prev: Map<string, MetricStatus>, timeout = 4000): Promise<Reading[]> {
  return withSession(ip, p, timeout, async (s) => {
    const vendor = isQnap(sysObjectId) ? await qnap(s, prev) : [];
    // A NAS's file systems are its volumes (reported above), plus dozens of snapshot mounts.
    const host = await hostResources(s, prev, { filesystems: !vendor.some((r) => r.group === "volume") });
    // Each costs a request or two on devices that aren't one.
    const power = await ups(s, prev);
    const print = power.length ? [] : await printer(s, prev);
    return [...host, ...vendor, ...power, ...print];
  });
}
