/**
 * Interface alerts for watched ports (src/lib/port-watch.ts), worked out at each SNMP poll from the
 * port's previous row and its new readings:
 *
 * - the link going down and coming back, including a bounce between two polls (ifLastChange moved);
 * - flapping: 4+ link changes within an hour is one alert, and single up/down alerts pause until the
 *   port has been steady for 30 minutes;
 * - the link speed dropping (1 Gbps → 100 Mbps), or the duplex going to half;
 * - being busy: above a share of the link speed for some minutes;
 * - errors and discards above a share of the packets between two polls.
 *
 * Every alert has a matching "back to normal" event, so a notification channel can follow it.
 */
import type { Interface } from "@/db/schema";
import { config } from "@/lib/config";
import { bps, duration, speed } from "@/lib/format";
import { isWatched, portLabel } from "@/lib/port-watch";

const HOUR = 60 * 60_000;
const FLAP_CHANGES = 4;
const FLAP_QUIET_MS = 30 * 60_000;
/** Too few errors to mean anything, whatever the share. */
const MIN_ERRORS = 10;

export type PortReading = Pick<
  Interface,
  "name" | "alias" | "descr" | "type" | "adminUp" | "operUp" | "speedMbps" | "duplex" | "lastChange" | "inBps" | "outBps" | "inErrors" | "outErrors" | "inDiscards" | "outDiscards" | "inPkts" | "outPkts"
>;

export type AlertState = Pick<Interface, "operChangedAt" | "changeTimes" | "flapping" | "utilHighSince" | "utilAlerted" | "errorsAlerted" | "discardsAlerted">;

export type PortEvent = { severity: "ok" | "warn" | "bad"; message: string };

const delta = (cur: number | null, before: number | null | undefined): number | null => (cur === null || before === null || before === undefined || cur < before ? null : cur - before);

/** New alert state for the port, and the events to log. `old` is undefined on the first poll. */
export function interfaceAlerts(old: Interface | undefined, cur: PortReading, now: Date): { state: Partial<AlertState>; events: PortEvent[] } {
  if (!old) return { state: { operChangedAt: now }, events: [] };
  const events: PortEvent[] = [];
  const state: Partial<AlertState> = {};
  const port = portLabel(cur);
  const t = now.getTime();

  const operChanged = old.operUp !== null && cur.operUp !== null && old.operUp !== cur.operUp;
  if (operChanged) state.operChangedAt = now;
  // A port someone turned off isn't a problem, and isn't watched for anything else either.
  if (!isWatched({ ...cur, watch: old.watch }) || cur.adminUp === false) {
    return { state: { ...state, changeTimes: [], flapping: false, utilHighSince: null, utilAlerted: false, errorsAlerted: false, discardsAlerted: false }, events };
  }

  // A smaller ifLastChange than before means the device restarted: counters started again too.
  const restarted = old.lastChange !== null && cur.lastChange !== null && cur.lastChange < old.lastChange;
  const bounced = operChanged || (!restarted && old.lastChange !== null && cur.lastChange !== null && cur.lastChange > old.lastChange);

  /* Flapping */
  // Timestamp arrays can come back from the driver as strings.
  const changeTimes = [...(old.changeTimes ?? []).map((d) => new Date(d)).filter((d) => t - d.getTime() < HOUR), ...(bounced ? [now] : [])];
  state.changeTimes = changeTimes;
  let flapping = old.flapping;
  if (!flapping && changeTimes.length >= FLAP_CHANGES) {
    flapping = true;
    events.push({ severity: "warn", message: `${port} is flapping: the link changed ${changeTimes.length} times in the last hour` });
  } else if (flapping && changeTimes.every((d) => t - d.getTime() >= FLAP_QUIET_MS)) {
    flapping = false;
    // Start counting afresh: the changes that made it flap would otherwise set it off again.
    state.changeTimes = [];
    events.push({ severity: "ok", message: `${port} stopped flapping and is ${cur.operUp ? "up" : "down"}` });
  }
  state.flapping = flapping;

  /* Link down and up (held back while flapping) */
  if (!flapping && !old.flapping) {
    if (operChanged && cur.operUp === false) events.push({ severity: "bad", message: `${port} went down` });
    else if (operChanged && cur.operUp) {
      const was = old.operChangedAt ? ` after ${duration(Math.max(60, Math.round((t - old.operChangedAt.getTime()) / 1000)))}` : "";
      events.push({ severity: "ok", message: `${port} is up again${was}` });
    } else if (bounced && cur.operUp) events.push({ severity: "warn", message: `${port} went down and came back up between two checks` });
  }

  if (!cur.operUp || !old.operUp) {
    // Readings on a down link mean nothing; start over when it's back.
    return { state: { ...state, utilHighSince: null }, events };
  }

  /* Speed and duplex */
  if (old.speedMbps && cur.speedMbps && old.speedMbps !== cur.speedMbps) {
    events.push(
      cur.speedMbps < old.speedMbps
        ? { severity: "warn", message: `${port} link speed dropped from ${speed(old.speedMbps)} to ${speed(cur.speedMbps)}` }
        : { severity: "ok", message: `${port} link speed is back up to ${speed(cur.speedMbps)} (was ${speed(old.speedMbps)})` },
    );
  }
  if (old.duplex && cur.duplex && old.duplex !== cur.duplex) {
    events.push(cur.duplex === "half" ? { severity: "warn", message: `${port} switched to half duplex: usually a speed/duplex mismatch with the other end` } : { severity: "ok", message: `${port} is back to full duplex` });
  }

  const recent = Boolean(old.polledAt && t - old.polledAt.getTime() <= HOUR) && !restarted;
  if (!recent) return { state, events };
  const mins = Math.max(1, Math.round((t - old.polledAt!.getTime()) / 60_000));

  /* Busy */
  const { utilPct, utilMin, errorPct, discardPct } = config.interfaceAlerts;
  const peak = Math.max(cur.inBps ?? -1, cur.outBps ?? -1);
  if (utilPct > 0 && cur.speedMbps && peak >= 0) {
    const pct = (peak / (cur.speedMbps * 1_000_000)) * 100;
    const traffic = `in ${bps(cur.inBps)}, out ${bps(cur.outBps)}`;
    if (pct >= utilPct) {
      const since = old.utilHighSince ?? now;
      state.utilHighSince = since;
      if (!old.utilAlerted && t - since.getTime() >= utilMin * 60_000) {
        state.utilAlerted = true;
        const forHow = utilMin > 0 ? ` for ${Math.max(utilMin, Math.round((t - since.getTime()) / 60_000))}+ minutes` : "";
        events.push({ severity: "warn", message: `${port} is at ${Math.round(pct)}% of its ${speed(cur.speedMbps)} link${forHow} (${traffic})` });
      }
    } else if (pct < utilPct - 10 || pct < utilPct / 2) {
      // A margin below the threshold, so a port hovering around it doesn't alert every poll.
      state.utilHighSince = null;
      if (old.utilAlerted) {
        state.utilAlerted = false;
        events.push({ severity: "ok", message: `${port} is back to normal use: ${Math.round(pct)}% (${traffic})` });
      }
    }
  }

  /* Errors and discards, as a share of the packets since the last poll */
  const pkts = (delta(cur.inPkts, old.inPkts) ?? 0) + (delta(cur.outPkts, old.outPkts) ?? 0);
  const rate = (count: number) => (count + pkts > 0 ? (count / (count + pkts)) * 100 : 0);
  const pct = (p: number) => (p >= 1 ? `${Math.round(p)}%` : `${Number(p.toPrecision(2))}%`);
  const check = (what: "errors" | "discards", inNow: number | null, inOld: number | null, outNow: number | null, outOld: number | null, threshold: number, alerted: boolean) => {
    const inD = delta(inNow, inOld);
    const outD = delta(outNow, outOld);
    if (threshold <= 0 || (inD === null && outD === null)) return;
    const count = (inD ?? 0) + (outD ?? 0);
    const share = rate(count);
    const key = what === "errors" ? "errorsAlerted" : "discardsAlerted";
    if (!alerted && count >= MIN_ERRORS && share >= threshold) {
      state[key] = true;
      const split = [inD ? `${inD.toLocaleString("en-US")} received` : null, outD ? `${outD.toLocaleString("en-US")} sent` : null].filter(Boolean).join(", ");
      events.push({ severity: "warn", message: `${port} has ${what}: ${split} in the last ${mins} min (${pct(share)} of packets)` });
    } else if (alerted && share < threshold / 2) {
      state[key] = false;
      events.push({ severity: "ok", message: `${port} ${what} are back to normal (${pct(share)} of packets)` });
    }
  };
  check("errors", cur.inErrors, old.inErrors, cur.outErrors, old.outErrors, errorPct, old.errorsAlerted);
  check("discards", cur.inDiscards, old.inDiscards, cur.outDiscards, old.outDiscards, discardPct, old.discardsAlerted);

  return { state, events };
}
