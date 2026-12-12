/** Server-side pieces shared by the Settings pages. */
import { and, count, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { deviceSsh, devices, jobs, localUsers, notificationChannels, snmpProfiles, virtualMachines, apiTokens } from "@/db/schema";
import { Panel, TableWrap, td, th } from "@/components/bits";
import { HoverRow } from "@/components/interactive";
import { config } from "@/lib/config";
import { bytes, timeAgo } from "@/lib/format";
import { jobDefs, type JobName } from "@/lib/job-defs";
import { SECTIONS, SETTING_FIELDS, type SettingSection } from "@/lib/settings-fields";
import { ouiCount } from "@/lib/oui";
import { httpsActive, readCertificate } from "@/lib/tls";
import { readStatus } from "@/lib/updates";
import { readAgentStatus } from "@/lib/capture/store";
import { APP_VERSION, compareVersions } from "@/lib/version";
import { isUnreadable, loadSettings, portalValue, serverTimeZone, settingSource } from "@/lib/settings-store";
import { Badge } from "@/ui/components";
import { color, radius, s, shadow, space } from "@/ui/theme";
import type { SectionKey, SectionStatus } from "./sections";
import { RunJob } from "./settings-forms";
import { SettingsSectionForm, type FieldState } from "./settings-section";

/** What each field currently is (portal → .env → default). Secrets only report whether one is set. */
export function fieldStates(section: SettingSection): FieldState[] {
  return SETTING_FIELDS.filter((f) => f.section === section).map((f) => {
    // An empty time zone means the server's, so show which one that is.
    const field = f.key === "TIME_ZONE" ? { ...f, placeholder: `${serverTimeZone()} (the server's)` } : f;
    const source = settingSource(field.key);
    const current = portalValue(field.key) ?? process.env[field.key]?.trim() ?? field.default;
    if (field.type === "secret") return { field, value: "", source, secretSet: Boolean(current), unreadable: isUnreadable(field.key) };
    return { field, value: current === "" && source !== "portal" ? field.default : current, source };
  });
}

/** One settings section as a panel: intro and form. */
export function SectionForm({ section, testLabel }: { section: SettingSection; testLabel?: string }) {
  return (
    <Panel title={SECTIONS[section].title}>
      <div style={s.stack(space.md)}>
        <p style={s.small}>{SECTIONS[section].intro}</p>
        <SettingsSectionForm section={section} fields={fieldStates(section)} testLabel={testLabel} />
      </div>
    </Panel>
  );
}

export async function jobRows() {
  return new Map((await db().select().from(jobs)).map((j) => [j.name, j]));
}

/**
 * Last run, result and a Run now button for the given jobs. `fold`: one line saying how they're
 * doing, opened to the table by a click, or by itself while one of them is failing.
 */
export async function JobsTable({ names, title = "Background jobs", fold = true }: { names: readonly JobName[]; title?: string; fold?: boolean }) {
  const rows = await jobRows();
  const now = Date.now();
  const set = names.filter((n) => jobDefs[n].enabled());
  const failing = set.filter((n) => rows.get(n)?.ok === false).length;
  const table = (
      <TableWrap>
        <thead>
          <tr>
            <th style={th}>Job</th>
            <th style={th}>Last run</th>
            <th style={th}>Result</th>
            <th style={th}>
              <span style={s.srOnly}>Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {names.map((name) => {
            const def = jobDefs[name];
            const row = rows.get(name);
            const enabled = def.enabled();
            const requested = Boolean(row?.requestedAt && (!row.startedAt || row.requestedAt > row.startedAt));
            return (
              <HoverRow key={name}>
                <td style={{ ...td, minWidth: 220 }}>
                  <strong style={{ color: color.ink }}>{def.label}</strong>
                  <div style={{ ...s.small, fontSize: "0.8rem" }}>{def.description}</div>
                </td>
                <td style={{ ...td, whiteSpace: "nowrap" }}>
                  {row?.startedAt ? timeAgo(row.startedAt, now) : "Not yet"}
                  {row?.durationMs ? <div style={{ ...s.small, fontSize: "0.8rem" }}>took {(row.durationMs / 1000).toFixed(1)}s</div> : null}
                </td>
                <td style={{ ...td, minWidth: 240 }}>
                  {!enabled ? (
                    <>
                      <Badge>Not set up</Badge>
                      <div style={{ ...s.small, fontSize: "0.8rem", marginTop: 4 }}>{def.disabledReason}</div>
                    </>
                  ) : row?.ok === false ? (
                    <>
                      <Badge tone="bad">Failed</Badge>
                      <div style={{ fontSize: "0.85rem", marginTop: 4, color: color.bad, overflowWrap: "anywhere" }}>{row.message}</div>
                    </>
                  ) : row?.ok ? (
                    <>
                      <Badge tone="ok">OK</Badge>
                      <div style={{ ...s.small, fontSize: "0.85rem", marginTop: 4 }}>{row.message}</div>
                    </>
                  ) : (
                    <span style={s.small}>Waiting for first run</span>
                  )}
                </td>
                <td style={{ ...td, textAlign: "right" }}>{enabled ? <RunJob name={name} label={def.label} requested={requested} /> : null}</td>
              </HoverRow>
            );
          })}
        </tbody>
      </TableWrap>
  );
  if (!fold) return <Panel title={title} pad={false}>{table}</Panel>;
  const state = failing ? `${failing} failing` : !set.length ? "Not set up" : set.every((n) => rows.get(n)?.ok) ? (set.length === 1 ? "Working" : "All working") : "Waiting for a first run";
  return (
    <details open={failing > 0} style={{ background: color.surface, border: `1px solid ${color.border}`, borderRadius: radius.lg, boxShadow: shadow.card, minWidth: 0 }}>
      <summary style={{ padding: "14px 18px", cursor: "pointer", fontWeight: 650, color: color.ink }}>
        {title}
        <span style={{ marginLeft: 10, fontWeight: 400, fontSize: "0.88rem", color: failing ? color.bad : color.muted }}>
          {names.length} job{names.length === 1 ? "" : "s"} · {state}
        </span>
      </summary>
      <div style={{ borderTop: `1px solid ${color.border}` }}>{table}</div>
    </details>
  );
}

/** Status of a connection that syncs through one job. */
function syncStatus(name: "ad" | "unifi", configured: boolean, rows: Awaited<ReturnType<typeof jobRows>>, now: number): SectionStatus {
  if (!configured) return { tone: "off", label: "Not set up" };
  const row = rows.get(name);
  if (row?.ok === false) return { tone: "bad", label: "Failed", summary: row.message ?? undefined };
  if (row?.ok) return { tone: "ok", label: "Connected", summary: `${row.message} · synced ${timeAgo(row.startedAt, now)}` };
  return { tone: "info", label: "Starting", summary: "The first sync starts within a few seconds." };
}

/** One line per section for the sidebar and the overview. */
export async function sectionStatuses(): Promise<Record<SectionKey, SectionStatus>> {
  await loadSettings();
  const now = Date.now();
  const rows = await jobRows();
  const [[profiles], [answering], hvHosts, [vmCount], vendors, [admin], update, cert, channels] = await Promise.all([
    db().select({ n: count() }).from(snmpProfiles),
    db().select({ n: count() }).from(devices).where(and(isNotNull(devices.snmpProfileId), isNull(devices.mergedIntoId))),
    db().select({ ok: deviceSsh.lastHypervOk }).from(deviceSsh).where(eq(deviceSsh.hypervEnabled, true)),
    db().select({ n: count() }).from(virtualMachines),
    ouiCount(),
    db().select().from(localUsers).orderBy(localUsers.id).limit(1),
    readStatus(),
    readCertificate().catch(() => null),
    db().select({ kind: notificationChannels.kind, enabled: notificationChannels.enabled, ok: notificationChannels.lastOk }).from(notificationChannels),
  ]);
  const tokenCount = (await db().select({ n: count() }).from(apiTokens))[0]?.n ?? 0;
  const [watch] = await db()
    .select({ monitored: sql<number>`count(*) filter (where ${devices.monitored})::int`, byKind: sql<number>`count(*) filter (where ${devices.hidden} = 'kind')::int`, byMac: sql<number>`count(*) filter (where ${devices.hidden} = 'mac')::int` })
    .from(devices)
    .where(isNull(devices.mergedIntoId));
  const skipKinds = config.skipKinds;
  const agent = await readAgentStatus();
  const certDays = cert ? Math.floor((cert.validTo.getTime() - now) / 86_400_000) : 0;
  const certUntil = cert ? `Valid until ${cert.validTo.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}.` : "";
  const newer = update?.latest && compareVersions(update.latest, APP_VERSION) > 0 ? update.latest : null;
  const failing = Object.values(jobDefs).filter((d) => d.enabled() && rows.get(d.name)?.ok === false);
  const snmpFailed = (["snmp-poll", "snmp-tables"] as const).map((n) => rows.get(n)).find((r) => r?.ok === false);
  const active = channels.filter((c) => c.enabled);
  const failingChannels = active.filter((c) => c.ok === false).length;
  const dns = config.dnsServers;
  const ports = config.tcpProbePorts;

  return {
    overview: { tone: "info", label: "" },
    ad: syncStatus("ad", config.ad.configured, rows, now),
    unifi: syncStatus("unifi", config.unifi.configured, rows, now),
    snmp:
      profiles!.n === 0
        ? { tone: "off", label: "No profiles" }
        : snmpFailed
          ? { tone: "bad", label: "Failed", summary: snmpFailed.message ?? undefined }
          : {
              tone: "ok",
              label: `${profiles!.n} profile${profiles!.n === 1 ? "" : "s"}`,
              summary: `${answering!.n} device${answering!.n === 1 ? "" : "s"} answering SNMP.`,
            },
    hyperv: !hvHosts.length
      ? { tone: "off", label: "No hosts" }
      : hvHosts.some((h) => h.ok === false)
        ? { tone: "bad", label: `${hvHosts.filter((h) => h.ok === false).length} failing`, summary: `${hvHosts.length} host${hvHosts.length === 1 ? "" : "s"}; see the failing ones on the Hyper-V hosts page.` }
        : { tone: "ok", label: `${hvHosts.length} host${hvHosts.length === 1 ? "" : "s"}`, summary: `${vmCount!.n} virtual machine${vmCount!.n === 1 ? "" : "s"} listed.` },
    network: {
      tone: "info",
      label: "",
      summary: `DNS: ${dns.length ? dns.join(", ") : "the container's resolver"}. Fallback ports: ${ports.length ? ports.join(", ") : "none (ping only)"}. Vendor list: ${vendors ? `${vendors.toLocaleString("en-US")} IEEE prefixes` : "built-in only"}.`,
    },
    devices: {
      tone: "info",
      label: skipKinds.length ? `${skipKinds.length} type${skipKinds.length === 1 ? "" : "s"} off` : "All types",
      summary: `${watch?.monitored ?? 0} monitored${watch?.byKind ? ` · ${watch.byKind} hidden by type` : ""}${watch?.byMac ? ` · ${watch.byMac} hidden by MAC` : ""}.`,
    },
    monitoring: {
      tone: "info",
      label: "",
      summary: `Checked every ${config.pingIntervalSec}s, down after ${config.downAfterFails} missed. History kept ${config.retentionDays} days.`,
    },
    notifications: !active.length
      ? { tone: "off", label: channels.length ? "All paused" : "Not set up", summary: "Events only show in the portal." }
      : active.some((c) => c.kind === "email") && !config.smtp.configured
        ? { tone: "bad", label: "No email server", summary: "Email destinations need the SMTP server and From address." }
        : failingChannels
          ? { tone: "bad", label: `${failingChannels} failing`, summary: "A destination couldn't be reached; it's retried automatically." }
          : { tone: "ok", label: `${active.length} destination${active.length === 1 ? "" : "s"}`, summary: `${active.filter((c) => c.kind === "email").length} email, ${active.filter((c) => c.kind === "webhook").length} webhook.` },
    logs: !config.logs.enabled
      ? { tone: "off", label: "Off" }
      : rows.get("logs")?.ok === false
        ? { tone: "bad", label: "Can't listen", summary: rows.get("logs")?.message ?? undefined }
        : { tone: "ok", label: "Listening", summary: "Syslog on UDP 514, traps on UDP 162." },
    capture: !agent.live
      ? { tone: "off", label: "Service not running", summary: "The capture service isn't part of this install yet, or has stopped." }
      : rows.get("capture")?.ok === false
        ? { tone: "bad", label: "Problem", summary: rows.get("capture")?.message ?? undefined }
        : { tone: "ok", label: `Keeps ${config.capture.keepDays} days`, summary: `${bytes(agent.status?.usedBytes ?? 0)} kept, up to ${bytes(config.capture.maxBytes)}.` },
    api: tokenCount ? { tone: "ok", label: `${tokenCount} token${tokenCount === 1 ? "" : "s"}`, summary: "Prometheus at /api/metrics; JSON under /api/v1." } : { tone: "off", label: "No tokens" },
    account: admin
      ? { tone: "ok", label: admin.username, summary: `Password last changed ${timeAgo(admin.passwordChangedAt, now)}.` }
      : { tone: "bad", label: "Not created" },
    https: !httpsActive()
      ? { tone: "off", label: "Not handled here", summary: "Plain HTTP (development, or NM_HTTPS=off)." }
      : !cert
        ? { tone: "bad", label: "No certificate" }
        : certDays < 0
          ? { tone: "bad", label: "Expired", summary: `Expired ${cert.validTo.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}. Install a renewed certificate.` }
          : cert.source === "self-signed"
            ? { tone: "info", label: "Self-signed", summary: `Browsers warn until you install a certificate. ${certUntil}` }
            : certDays <= 30
              ? { tone: "bad", label: `${certDays} days left`, summary: `${cert.subject}. Install the renewed certificate soon.` }
              : { tone: "ok", label: "Installed", summary: `${cert.subject}, issued by ${cert.issuer}. ${certUntil}` },
    updates: !update
      ? { tone: "off", label: APP_VERSION, summary: "Installed without the updater: update by hand." }
      : newer
        ? { tone: "info", label: `${newer} available`, summary: config.updates.auto ? `Installs automatically at ${String(config.updates.hour).padStart(2, "0")}:00.` : "Automatic updates are off." }
        : { tone: "ok", label: "Up to date", summary: `Version ${APP_VERSION}.` },
    jobs: failing.length
      ? { tone: "bad", label: `${failing.length} failing`, summary: `${failing.map((d) => d.label).join(", ")}.` }
      : { tone: "ok", label: "All OK", summary: "Every set-up job's last run worked." },
  };
}
