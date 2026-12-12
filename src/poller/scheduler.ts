/**
 * In-process scheduler, started once from src/instrumentation.ts. Every few seconds it starts any
 * job that is due or was requested from the portal ("Run now" sets jobs.requested_at). A job never
 * overlaps itself. Results land in the jobs table for the Settings page.
 */
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { jobs } from "@/db/schema";
import { JOB_NAMES, jobDefs, type JobName } from "@/lib/job-defs";
import { loadSettings } from "@/lib/settings-store";
import { internetChecks } from "./internet";
import { updatesJob } from "./updates";
import { hypervAll } from "./hyperv";
import { logEvent } from "./inventory";
import { notifyAll } from "./notify";
import { adSync, configBackupAll, identifyDevices, ouiUpdate, pingAll, prune, scanDueSubnets, snmpDiscover, snmpPoll, snmpTables, unifiSync } from "./jobs";
import { serviceChecksAll } from "./services";
import { scanCertificates } from "./certificates";
import { logReceiverJob } from "./logs";
import { captureJob } from "./capture";

/** `manual` is true when the run came from "Run now" in the portal. */
const runners: Record<JobName, (opts: { manual: boolean }) => Promise<string | null>> = {
  ping: pingAll,
  internet: internetChecks,
  scan: scanDueSubnets,
  identify: () => identifyDevices(),
  oui: ouiUpdate,
  "snmp-discover": ({ manual }) => snmpDiscover({ retryAll: manual }),
  "snmp-poll": snmpPoll,
  "snmp-tables": snmpTables,
  unifi: unifiSync,
  ad: adSync,
  hyperv: hypervAll,
  "config-backup": configBackupAll,
  services: serviceChecksAll,
  certificates: scanCertificates,
  logs: logReceiverJob,
  capture: captureJob,
  notify: notifyAll,
  updates: updatesJob,
  prune,
};

const TICK_MS = 5_000;
const state = globalThis as unknown as { __nmScheduler?: { timer: NodeJS.Timeout; running: Set<JobName>; lastStart: Map<JobName, number> } };

/** `wasOk` is the previous run's result: a job that starts failing, or works again, is logged as an event (and so can be notified). */
async function runJob(name: JobName, s: NonNullable<typeof state.__nmScheduler>, manual = false, wasOk: boolean | null = null) {
  s.running.add(name);
  const startedAt = new Date();
  s.lastStart.set(name, startedAt.getTime());
  try {
    const message = await runners[name]({ manual });
    // The scan job only records a run when it actually scanned something.
    if (message === null) return;
    await db()
      .insert(jobs)
      .values({ name, startedAt, finishedAt: new Date(), ok: true, message, durationMs: Date.now() - startedAt.getTime() })
      .onConflictDoUpdate({ target: jobs.name, set: { startedAt, finishedAt: new Date(), ok: true, message, durationMs: Date.now() - startedAt.getTime() } });
    if (wasOk === false) await logEvent({ label: jobDefs[name].label, type: "job", severity: "ok", message: `${jobDefs[name].label} is working again` }).catch(() => {});
  } catch (err) {
    const message = (err as Error).message?.slice(0, 500) || String(err);
    console.error(`[poller] ${name} failed:`, err);
    await db()
      .insert(jobs)
      .values({ name, startedAt, finishedAt: new Date(), ok: false, message, durationMs: Date.now() - startedAt.getTime() })
      .onConflictDoUpdate({ target: jobs.name, set: { startedAt, finishedAt: new Date(), ok: false, message, durationMs: Date.now() - startedAt.getTime() } })
      .catch(() => {});
    if (wasOk !== false) await logEvent({ label: jobDefs[name].label, type: "job", severity: "warn", message: `${jobDefs[name].label} failed: ${message}` }).catch(() => {});
  } finally {
    s.running.delete(name);
  }
}

async function tick(s: NonNullable<typeof state.__nmScheduler>) {
  let rows: (typeof jobs.$inferSelect)[] = [];
  try {
    await loadSettings();
    rows = await db().select().from(jobs);
  } catch (err) {
    console.error("[poller] database unavailable:", (err as Error).message);
    return;
  }
  const byName = new Map(rows.map((r) => [r.name, r]));
  const now = Date.now();
  for (const name of JOB_NAMES) {
    const def = jobDefs[name];
    if (s.running.has(name) || !def.enabled()) continue;
    const row = byName.get(name);
    const last = s.lastStart.get(name) ?? row?.startedAt?.getTime() ?? 0;
    const requested = row?.requestedAt && row.requestedAt.getTime() > last;
    if (requested || now - last >= def.intervalMs()) {
      if (requested) await db().update(jobs).set({ requestedAt: null }).where(eq(jobs.name, name));
      void runJob(name, s, Boolean(requested), row?.ok ?? null);
    }
  }
}

export function startScheduler() {
  if (state.__nmScheduler) return;
  const s = { running: new Set<JobName>(), lastStart: new Map<JobName, number>(), timer: setInterval(() => void tick(s), TICK_MS) };
  state.__nmScheduler = s;
  console.log("[poller] scheduler started");
  void tick(s);
}
