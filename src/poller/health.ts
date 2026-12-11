/**
 * SNMP health collectors: what a device reports about itself beyond its interfaces.
 *
 * - HOST-RESOURCES-MIB (any Linux-based box: NAS, firewall, access points): CPU load per core,
 *   memory, swap and file systems.
 * - UCD-SNMP-MIB: memory, for agents without hrStorage (UniFi access points).
 * - QNAP (enterprise 55062, QTS 5+; 24681 on older firmware): disks with health and temperature,
 *   RAID groups, volumes, fans and the system temperature.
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
export const ALERT_GROUPS: ReadonlySet<MetricGroup> = new Set(["filesystem", "disk", "raid", "volume", "fan", "temperature"]);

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
    return [...host, ...vendor];
  });
}
