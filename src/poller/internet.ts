/**
 * Internet monitor. Every 30 seconds it checks along the path: the firewall ("local" targets), then
 * several services on the internet (ping, DNS lookups, an HTTPS request). Which links answer tells
 * an ISP outage from a problem on the local network:
 *
 *   firewall answers, nothing beyond it does  → the internet connection (ISP) is down
 *   firewall doesn't answer either             → the problem is on the local network
 *   internet answers but lookups fail          → DNS is broken
 *
 * An outage opens after two bad rounds in a row (so one lost packet isn't an outage) and closes on the
 * first good round. Outages are kept in internet_outages and logged as events.
 */
import { Resolver } from "node:dns/promises";
import { and, asc, count, desc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { devices, internetOutages, internetSamples, internetTargets, jobs, type InternetTarget } from "@/db/schema";
import { duration } from "@/lib/format";
import { isIPv4, ipSortKey } from "@/lib/net";
import { displayName, logEvent } from "./inventory";
import { icmpPing } from "./probe";

export const INTERNET_INTERVAL_MS = 30_000;
/** Bad rounds in a row before an outage is declared. */
const CONFIRM_ROUNDS = 2;

export type CheckResult = { ok: boolean; latencyMs: number | null; error?: string; detail?: string };

/* ------------------------------ Checks ------------------------------ */

async function checkPing(host: string): Promise<CheckResult> {
  // Two tries, so a single lost packet doesn't count as a failure.
  for (let i = 0; i < 2; i++) {
    const t = await icmpPing(host, 1500);
    if (t !== null) return { ok: true, latencyMs: t };
  }
  return { ok: false, latencyMs: null, error: "No reply to ping" };
}

async function checkDns(server: string, name: string): Promise<CheckResult> {
  const resolver = new Resolver({ timeout: 2500, tries: 2 });
  if (server) resolver.setServers([server]);
  const t0 = performance.now();
  try {
    const addrs = await resolver.resolve4(name || "www.google.com");
    return { ok: addrs.length > 0, latencyMs: performance.now() - t0, error: addrs.length ? undefined : "No addresses returned" };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return { ok: false, latencyMs: null, error: code === "ETIMEOUT" || code === "ECONNREFUSED" ? "DNS server didn't answer" : code === "ENOTFOUND" ? "Name not found" : code || "Lookup failed" };
  }
}

async function checkHttp(url: string): Promise<CheckResult> {
  const t0 = performance.now();
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(6000), redirect: "manual", cache: "no-store", headers: { "user-agent": "network-monitor" } });
    const latencyMs = performance.now() - t0;
    const body = (await res.text()).slice(0, 4000);
    // Cloudflare's /cdn-cgi/trace says which public address the request came from.
    const ip = /^ip=([0-9a-f.:]+)$/m.exec(body)?.[1];
    return { ok: true, latencyMs, detail: ip };
  } catch (err) {
    const e = err as Error & { cause?: { code?: string } };
    const code = e.cause?.code ?? e.name;
    return {
      ok: false,
      latencyMs: null,
      error: code === "TimeoutError" ? "No response within 6 seconds" : code === "ENOTFOUND" || code === "EAI_AGAIN" ? "Couldn't look up the site's name" : code === "ECONNREFUSED" ? "Connection refused" : code || "Request failed",
    };
  }
}

export function runCheck(t: Pick<InternetTarget, "kind" | "host" | "query">): Promise<CheckResult> {
  if (t.kind === "dns") return checkDns(t.host, t.query);
  if (t.kind === "http") return checkHttp(t.host);
  return checkPing(t.host);
}

/* ----------------------------- Diagnosis ----------------------------- */

export type VerdictState = "ok" | "partial" | "internet" | "local" | "dns" | "unknown";
export type Verdict = { state: VerdictState; title: string; detail: string };

type Checked = { name: string; role: "local" | "internet"; kind: "ping" | "dns" | "http"; ok: boolean | null };

/** Decide what's wrong from the latest result of each check. Shared by the job and the page. */
export function diagnose(checks: Checked[]): Verdict {
  const known = checks.filter((c) => c.ok !== null);
  if (!known.length) return { state: "unknown", title: "No results yet", detail: "The first checks run within 30 seconds." };
  const local = known.filter((c) => c.role === "local");
  const reach = known.filter((c) => c.role === "internet" && c.kind !== "dns");
  const dns = known.filter((c) => c.role === "internet" && c.kind === "dns");
  const localDown = local.length > 0 && local.every((c) => !c.ok);
  const reachDown = reach.length > 0 && reach.every((c) => !c.ok);
  const dnsDown = dns.length > 0 && dns.every((c) => !c.ok);
  const names = (list: Checked[]) => list.map((c) => c.name).join(", ");

  if (localDown && (reachDown || !reach.length)) {
    return {
      state: "local",
      title: "Local network problem",
      detail: `${names(local)} isn't answering${reach.length ? ", and nothing on the internet is either" : ""}. The problem is between this monitor and the firewall (the local network, a switch, or the firewall itself), so it may not be the ISP.`,
    };
  }
  if (reachDown) {
    return {
      state: "internet",
      title: "Internet outage",
      detail: local.length
        ? `${names(local)} answers, but nothing on the internet does. The local network is fine: the internet connection (ISP) is down.`
        : "Nothing on the internet answers. Add your firewall as a local check to tell an ISP outage from a local network problem.",
    };
  }
  if (dnsDown) {
    return { state: "dns", title: "DNS problem", detail: `The internet answers, but name lookups fail (${names(dns)}). Websites won't load by name until DNS works again.` };
  }
  const failed = known.filter((c) => !c.ok);
  if (failed.length) {
    return {
      state: "partial",
      title: "Internet is up, some checks failing",
      detail: localDown ? `${names(local)} stopped answering ping, but the internet is reachable.` : `No reply from ${names(failed)}. The rest answer, so this isn't an outage.`,
    };
  }
  return { state: "ok", title: "Internet is up", detail: local.length ? "The firewall and every internet check answer." : "Every internet check answers." };
}

/** Outage length: seconds under a minute, else the usual "3h 12m". */
export function outageLength(sec: number): string {
  return sec < 60 ? `${Math.max(1, Math.round(sec))}s` : duration(sec);
}

export const outageLabels: Record<"internet" | "local" | "dns", string> = {
  internet: "Internet outage (ISP)",
  local: "Local network problem",
  dns: "DNS problem",
};

/* ------------------------------ Defaults ----------------------------- */

type NewTarget = Pick<InternetTarget, "name" | "kind" | "role" | "host" | "query">;

/** The firewall (or router) in the inventory, for the local check. */
async function findGateway(): Promise<{ name: string; ip: string } | null> {
  const rows = await db()
    .select()
    .from(devices)
    .where(and(inArray(devices.kind, ["firewall", "router"]), isNull(devices.mergedIntoId)));
  rows.sort((a, b) => (a.kind === b.kind ? ipSortKey(a.ip) - ipSortKey(b.ip) : a.kind === "firewall" ? -1 : 1));
  const d = rows[0];
  return d ? { name: displayName(d), ip: d.ip } : null;
}

export async function recommendedTargets(): Promise<NewTarget[]> {
  const gw = await findGateway();
  return [
    ...(gw ? [{ name: gw.name, kind: "ping" as const, role: "local" as const, host: gw.ip, query: "" }] : []),
    { name: "Cloudflare DNS", kind: "ping", role: "internet", host: "1.1.1.1", query: "" },
    { name: "Google DNS", kind: "ping", role: "internet", host: "8.8.8.8", query: "" },
    { name: "Quad9", kind: "ping", role: "internet", host: "9.9.9.9", query: "" },
    { name: "Name lookup", kind: "dns", role: "internet", host: "", query: "www.google.com" },
    { name: "Cloudflare HTTPS", kind: "http", role: "internet", host: "https://www.cloudflare.com/cdn-cgi/trace", query: "" },
  ];
}

/** Adds the recommended checks that aren't on the list yet. Returns how many were added. */
export async function addRecommendedTargets(): Promise<number> {
  const existing = await db().select().from(internetTargets);
  const have = new Set(existing.map((t) => `${t.kind}|${t.host}|${t.query}`));
  const add = (await recommendedTargets()).filter((t) => !have.has(`${t.kind}|${t.host}|${t.query}`));
  const start = existing.reduce((m, t) => Math.max(m, t.position), -1) + 1;
  if (add.length) await db().insert(internetTargets).values(add.map((t, i) => ({ ...t, position: start + i })));
  return add.length;
}

export function describeTarget(t: Pick<InternetTarget, "kind" | "host" | "query">): string {
  if (t.kind === "dns") return `Look up ${t.query || "www.google.com"} ${t.host ? `at ${t.host}` : "with the system's DNS"}`;
  if (t.kind === "http") return `HTTPS ${t.host.replace(/^https?:\/\//, "")}`;
  return `Ping ${t.host}`;
}

export function validTarget(kind: string, host: string): string | null {
  if (kind === "ping") return isIPv4(host) || /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host) ? null : "Enter an IP address or host name.";
  if (kind === "dns") return host === "" || isIPv4(host) ? null : "Enter the DNS server's IP address, or leave it empty to use the system's DNS.";
  if (kind === "http") {
    try {
      const u = new URL(host);
      return u.protocol === "https:" || u.protocol === "http:" ? null : "Enter a web address starting with https://.";
    } catch {
      return "Enter a web address starting with https://.";
    }
  }
  return "Pick a check type.";
}

/* -------------------------------- Job -------------------------------- */

const state = globalThis as unknown as { __nmInternet?: { kind: "internet" | "local" | "dns" | null; since: Date; rounds: number } };

export async function internetChecks(): Promise<string> {
  // First run ever: start with the recommended checks.
  const [row] = await db().select({ n: count() }).from(internetTargets);
  if (!row?.n) {
    const ran = await db().select({ name: jobs.name }).from(jobs).where(eq(jobs.name, "internet"));
    if (!ran.length) await addRecommendedTargets();
  }

  const targets = await db().select().from(internetTargets).where(eq(internetTargets.enabled, true)).orderBy(asc(internetTargets.position), asc(internetTargets.id));
  if (!targets.length) return "No internet checks set up";

  const now = new Date();
  const results = await Promise.all(targets.map(async (t) => ({ t, r: await runCheck(t) })));

  await db()
    .insert(internetSamples)
    .values(results.map(({ t, r }) => ({ targetId: t.id, at: now, ok: r.ok, latencyMs: r.latencyMs })));
  for (const { t, r } of results) {
    const ipChanged = r.detail !== undefined && r.detail !== t.detail;
    await db()
      .update(internetTargets)
      .set({ lastOk: r.ok, lastLatencyMs: r.latencyMs, lastCheckedAt: now, lastError: r.ok ? null : (r.error ?? "Failed"), ...(ipChanged ? { detail: r.detail, detailChangedAt: now } : {}) })
      .where(eq(internetTargets.id, t.id));
    if (ipChanged && t.detail) {
      await logEvent({ label: "Internet", type: "changed", severity: "warn", message: `Public IP address changed from ${t.detail} to ${r.detail}` });
    }
  }

  const verdict = diagnose(results.map(({ t, r }) => ({ name: t.name, role: t.role, kind: t.kind, ok: r.ok })));
  const badKind = verdict.state === "internet" || verdict.state === "local" || verdict.state === "dns" ? verdict.state : null;
  const s = (state.__nmInternet ??= { kind: null, since: now, rounds: 0 });
  if (badKind === s.kind) s.rounds++;
  else Object.assign(s, { kind: badKind, since: now, rounds: 1 });

  const open = (await db().select().from(internetOutages).where(isNull(internetOutages.endedAt)).orderBy(desc(internetOutages.startedAt)).limit(1))[0];
  const close = async (o: typeof open & object) => {
    await db().update(internetOutages).set({ endedAt: now }).where(eq(internetOutages.id, o.id));
    const secs = Math.round((now.getTime() - o.startedAt.getTime()) / 1000);
    await logEvent({ label: "Internet", type: "up", severity: "ok", message: `${outageLabels[o.kind]} ended after ${outageLength(secs)}` });
  };

  if (badKind && s.rounds >= CONFIRM_ROUNDS && open?.kind !== badKind) {
    if (open) await close(open);
    await db().insert(internetOutages).values({ kind: badKind, startedAt: s.since, detail: verdict.detail });
    await logEvent({ label: "Internet", type: "down", severity: badKind === "internet" ? "bad" : "warn", message: `${outageLabels[badKind]}: ${verdict.detail}` });
  } else if (!badKind && open) {
    await close(open);
  }

  const answered = results.filter(({ r }) => r.ok).length;
  return `${verdict.title} · ${answered} of ${results.length} checks answered`;
}
