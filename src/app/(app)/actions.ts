"use server";

import { and, eq, isNull, lt, or, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { DEVICE_KINDS, deviceSsh, devices, hiddenMacs, interfaces, internetTargets, jobs, localUsers, notificationChannels, snmpProfiles, subnets, virtualMachines, type ChannelFormat, type DeviceKind, type EventType, type NotificationChannel } from "@/db/schema";
import { endSession, forgetEpoch, requireUser, startSession } from "@/lib/auth";
import { hashPassword, passwordProblem, verifyPassword } from "@/lib/passwords";
import { readStatus, requestCheck, requestInstall } from "@/lib/updates";
import { APP_VERSION, compareVersions } from "@/lib/version";
import { JOB_NAMES, type JobName } from "@/lib/job-defs";
import { SCAN_INTERVALS } from "@/lib/format";
import { config } from "@/lib/config";
import { isIPv4, parseCidr } from "@/lib/net";
import { FIELD_BY_KEY, SETTING_FIELDS, type SettingSection } from "@/lib/settings-fields";
import { encrypt, saveSettings } from "@/lib/settings-store";
import { applyMonitoringRules } from "@/lib/monitoring";
import { channelUrl, deliver, testEvents, verifySmtp } from "@/lib/notify";
import { CHANNEL_TYPE_VALUES, EMAIL_RE, FORMAT_OPTIONS, GROUP_OPTIONS, isDiscordWebhook, KIND_MODE_OPTIONS, parseRecipients, SEVERITY_OPTIONS, TAG_MODE_OPTIONS, type KindMode } from "@/lib/notify-options";
import { cleanTags } from "@/lib/tags";
import { canonicalTags } from "@/lib/device-filters";
import { backupDevice } from "@/lib/ssh";
import { installCertificate, makeSelfSigned, parseNames } from "@/lib/tls";
import { fetchComputers } from "@/poller/ad";
import { fetchUnifi } from "@/poller/unifi";
import { addRecommendedTargets, validTarget } from "@/poller/internet";
import { clearSubnetCache, displayName, logEvent, releaseOrphanAddresses, subnetFor, upsertDevice } from "@/poller/inventory";
import { getSystem } from "@/poller/snmp";
import { pollHypervHost } from "@/poller/hyperv";
import { latestEventId } from "@/poller/notify";

/** `values` echoes what was submitted so a form that fails validation keeps what the user typed. */
export type FormState = { ok?: string; error?: string; fieldErrors?: Record<string, string>; values?: Record<string, string> } | null;

const echo = (fd: FormData, skip: string[] = []): Record<string, string> =>
  Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$") && !skip.includes(k)).map(([k, v]) => [k, String(v)]));

const field = (fd: FormData, name: string) => String(fd.get(name) ?? "").trim();

/* ------------------------------ Subnets ------------------------------ */

export async function addSubnet(_: FormState, fd: FormData): Promise<FormState> {
  await requireUser();
  const fieldErrors: Record<string, string> = {};
  const cidr = parseCidr(field(fd, "cidr"));
  if (!cidr) fieldErrors.cidr = "Enter a network like 10.10.20.0/24.";
  else if (cidr.prefix < 20) fieldErrors.cidr = "Use /20 or smaller (at most 4,094 addresses). Split bigger networks into several subnets.";
  const vlanText = field(fd, "vlan");
  const vlan = vlanText ? Number(vlanText) : null;
  if (vlan !== null && (!Number.isInteger(vlan) || vlan < 1 || vlan > 4094)) fieldErrors.vlan = "VLAN IDs run from 1 to 4094.";
  const interval = Number(field(fd, "interval"));
  if (!SCAN_INTERVALS.includes(interval as (typeof SCAN_INTERVALS)[number])) fieldErrors.interval = "Pick how often to scan.";
  if (Object.keys(fieldErrors).length) return { error: "Check the highlighted fields.", fieldErrors, values: echo(fd) };

  const inserted = await db()
    .insert(subnets)
    .values({ cidr: cidr!.text, name: field(fd, "name"), vlan, scanIntervalMin: interval, scanRequestedAt: new Date() })
    .onConflictDoNothing()
    .returning({ id: subnets.id });
  if (!inserted.length) return { error: `${cidr!.text} is already on the list.`, fieldErrors: { cidr: "Already added." }, values: echo(fd) };

  // Attach devices already known in this range.
  clearSubnetCache();
  const all = await db().select({ id: devices.id, ip: devices.ip, subnetId: devices.subnetId }).from(devices);
  for (const d of all) {
    const s = await subnetFor(d.ip);
    if (s !== d.subnetId) await db().update(devices).set({ subnetId: s }).where(eq(devices.id, d.id));
  }
  await requestJob("scan");
  revalidatePath("/subnets");
  return { ok: `${cidr!.text} added. The first scan starts within a few seconds.` };
}

export async function scanSubnetNow(id: number) {
  await requireUser();
  await db().update(subnets).set({ scanRequestedAt: new Date() }).where(eq(subnets.id, id));
  await requestJob("scan");
  revalidatePath("/subnets");
}

export async function setSubnetEnabled(id: number, enabled: boolean) {
  await requireUser();
  await db().update(subnets).set({ scanEnabled: enabled }).where(eq(subnets.id, id));
  revalidatePath("/subnets");
}

export async function setSubnetInterval(id: number, minutes: number) {
  await requireUser();
  if (!SCAN_INTERVALS.includes(minutes as (typeof SCAN_INTERVALS)[number])) return;
  await db().update(subnets).set({ scanIntervalMin: minutes }).where(eq(subnets.id, id));
  revalidatePath("/subnets");
}

/** Removes the subnet. Its devices stay (they're still monitored), just without a subnet. */
export async function deleteSubnet(id: number) {
  await requireUser();
  await db().delete(subnets).where(eq(subnets.id, id));
  clearSubnetCache();
  revalidatePath("/subnets");
}

/* ------------------------------ Devices ------------------------------ */

export async function addDevice(_: FormState, fd: FormData): Promise<FormState> {
  await requireUser();
  const ip = field(fd, "ip");
  const name = field(fd, "name");
  if (!isIPv4(ip)) return { error: "Check the highlighted fields.", fieldErrors: { ip: "Enter an IPv4 address like 10.10.20.15." }, values: echo(fd) };
  const existing = await db().select({ id: devices.id, hidden: devices.hidden }).from(devices).where(eq(devices.ip, ip)).limit(1);
  if (existing[0]?.hidden) return { error: `${ip} is already known, but hidden. Show hidden devices in the Status filter and open it to monitor it.`, fieldErrors: { ip: "Already added, hidden." }, values: echo(fd) };
  if (existing.length) return { error: `${ip} is already being monitored.`, fieldErrors: { ip: "Already added." }, values: echo(fd) };
  // Added by hand to be watched: monitored whatever its type turns out to be.
  await upsertDevice(ip, "manual", { set: { name: name || null, monitorOverride: true } });
  await requestJob("ping");
  revalidatePath("/devices");
  return { ok: `${name || ip} added. Its first check runs within a minute.` };
}

export async function updateDevice(id: number, _: FormState, fd: FormData): Promise<FormState> {
  await requireUser();
  const kind = field(fd, "kind");
  const profile = field(fd, "snmpProfileId");
  if (kind && kind !== "auto" && !DEVICE_KINDS.includes(kind as DeviceKind)) return { error: "Pick a device type from the list." };
  const monitor = field(fd, "monitor");
  if (!(monitor in MONITOR_CHOICES)) return { error: "Pick whether to monitor this device." };
  const profileId = profile && profile !== "auto" ? Number(profile) : null;
  await db()
    .update(devices)
    .set({
      name: field(fd, "name") || null,
      notes: field(fd, "notes"),
      monitorOverride: MONITOR_CHOICES[monitor as keyof typeof MONITOR_CHOICES],
      ...(kind === "auto" || !kind ? { kindLocked: false } : { kind: kind as DeviceKind, kindLocked: true }),
      snmpProfileId: profileId,
      // "Auto-detect" re-runs discovery on the next pass.
      ...(profileId === null ? { snmpTriedAt: null } : {}),
    })
    .where(eq(devices.id, id));
  await applyMonitoringRules();
  await requestJob("ping");
  if (profileId === null) await requestJob("snmp-discover");
  revalidatePath(`/devices/${id}`);
  revalidatePath("/devices");
  return { ok: "Saved." };
}

export async function deleteDevice(id: number) {
  await requireUser();
  const d = (await db().select().from(devices).where(eq(devices.id, id)).limit(1))[0];
  if (d) {
    await db().delete(devices).where(eq(devices.id, id));
    await releaseOrphanAddresses();
    await logEvent({ label: displayName(d), type: "changed", message: `${displayName(d)} (${d.ip}) deleted from the portal` });
  }
  revalidatePath("/devices");
  redirect("/devices");
}

/** Splits a merged address back out into its own device; automatic merging leaves it alone after this. */
export async function separateAddress(id: number) {
  await requireUser();
  const d = (await db().select().from(devices).where(eq(devices.id, id)).limit(1))[0];
  if (!d?.mergedIntoId) return;
  const parent = (await db().select().from(devices).where(eq(devices.id, d.mergedIntoId)).limit(1))[0];
  await db().update(devices).set({ mergedIntoId: null, noMerge: true }).where(eq(devices.id, id));
  await logEvent({ deviceId: id, label: displayName(d), type: "changed", message: `${d.ip} separated from ${parent ? displayName(parent) : "its device"} in the portal` });
  revalidatePath("/devices");
  revalidatePath(`/devices/${d.mergedIntoId}`);
}

/* ------------------------------ Which devices are monitored ------------------------------ */

/** The device form's Monitoring choices, as the override stored on the device. */
const MONITOR_CHOICES = { auto: null, always: true, never: false } as const;

function revalidateMonitoring(id?: number) {
  revalidatePath("/devices");
  if (id) revalidatePath(`/devices/${id}`);
  revalidatePath("/settings", "layout");
  revalidatePath("/map");
  revalidatePath("/");
}

/**
 * Hides a device by its MAC address: it isn't monitored or listed, and stays hidden at whatever
 * address it turns up at, until someone unhides it.
 */
export async function hideDevice(id: number): Promise<FormState> {
  const user = await requireUser();
  const d = (await db().select().from(devices).where(eq(devices.id, id)).limit(1))[0];
  if (!d) return { error: "That device no longer exists." };
  if (!d.mac) return { error: "This device's MAC address isn't known yet, so it can't be hidden by MAC. Set Monitoring to Never in its settings instead." };
  await db().insert(hiddenMacs).values({ mac: d.mac, label: displayName(d), hiddenBy: user.username }).onConflictDoNothing();
  await applyMonitoringRules();
  await logEvent({ deviceId: id, label: displayName(d), type: "changed", message: `${displayName(d)} (${d.ip}, ${d.mac}) hidden by ${user.username}: not monitored any more` });
  revalidateMonitoring(id);
  return { ok: `${displayName(d)} is hidden. It isn't monitored, and stays hidden if it turns up at another address.` };
}

/** Takes a MAC address off the hidden list. Its devices follow the device-type rule (or their own setting) again. */
export async function unhideMac(mac: string): Promise<FormState> {
  const user = await requireUser();
  const gone = await db().delete(hiddenMacs).where(eq(hiddenMacs.mac, mac)).returning();
  if (!gone.length) return { error: "That MAC address isn't hidden." };
  await applyMonitoringRules();
  const rows = await db().select().from(devices).where(eq(devices.mac, mac));
  for (const d of rows.filter((r) => !r.mergedIntoId)) {
    await logEvent({ deviceId: d.id, label: displayName(d), type: "changed", message: `${displayName(d)} (${d.ip}, ${mac}) unhidden by ${user.username}${d.monitored ? "" : `: still not monitored (${d.hidden === "kind" ? "its type isn't monitored" : "monitoring is set to never"})`}` });
  }
  await requestJob("ping");
  revalidateMonitoring(rows[0]?.id);
  const d = rows.find((r) => !r.mergedIntoId);
  if (!d) return { ok: `${mac} unhidden.` };
  return { ok: d.monitored ? `${displayName(d)} unhidden and monitored again.` : `${displayName(d)} unhidden, but still not monitored: ${d.hidden === "kind" ? "its type is turned off in Settings → Monitored devices. Choose Monitor anyway to override that." : "its Monitoring setting is Never."}` };
}

/** "Monitor anyway" (true), "Never monitor" (false), or back to the device-type rule (null). */
export async function setMonitorOverride(id: number, value: boolean | null): Promise<FormState> {
  const user = await requireUser();
  const d = (await db().select().from(devices).where(eq(devices.id, id)).limit(1))[0];
  if (!d) return { error: "That device no longer exists." };
  await db().update(devices).set({ monitorOverride: value }).where(eq(devices.id, id));
  await applyMonitoringRules();
  const after = (await db().select().from(devices).where(eq(devices.id, id)).limit(1))[0]!;
  if (value === true) await logEvent({ deviceId: id, label: displayName(d), type: "changed", message: `${displayName(d)} (${d.ip}) set to always be monitored by ${user.username}` });
  await requestJob("ping");
  revalidateMonitoring(id);
  if (after.hidden === "mac") return { ok: `Saved, but ${displayName(d)} stays hidden until its MAC address is unhidden.` };
  return { ok: after.monitored ? `${displayName(d)} is monitored. Its first check runs within a minute.` : after.hidden ? `${displayName(d)} follows the device-type rule again: not monitored, and hidden.` : `${displayName(d)} isn't monitored.` };
}

/** Saves which device types are monitored (stored as the ones that aren't) and applies it straight away. */
export async function saveMonitoredKinds(_: FormState, fd: FormData): Promise<FormState> {
  await requireUser();
  const ticked = new Set(fd.getAll("kinds").map(String));
  const skip = DEVICE_KINDS.filter((k) => !ticked.has(k));
  await saveSettings({ MONITOR_SKIP_KINDS: skip.join(",") });
  await applyMonitoringRules();
  await requestJob("ping");
  revalidateMonitoring();
  const [c] = await db()
    .select({ hidden: sql<number>`count(*) filter (where ${devices.hidden} = 'kind')::int`, anyway: sql<number>`count(*) filter (where ${devices.monitorOverride} and ${devices.kind} in (${skip.length ? sql.join(skip.map((k) => sql`${k}`), sql`, `) : sql`null`}))::int` })
    .from(devices)
    .where(isNull(devices.mergedIntoId));
  const hidden = c?.hidden ?? 0;
  const anyway = c?.anyway ?? 0;
  if (!skip.length) return { ok: "Saved. Every device type is monitored." };
  return {
    ok: `Saved. ${hidden} device${hidden === 1 ? "" : "s"} of the unticked types ${hidden === 1 ? "is" : "are"} now hidden and not monitored${anyway ? `; ${anyway} set to Monitor anyway still ${anyway === 1 ? "is" : "are"}` : ""}.`,
  };
}

/** Deletes devices not seen for `days` days (never-seen ones count from when they were added). */
export async function removeStaleDevices(days: number): Promise<number> {
  await requireUser();
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const removed = await db()
    .delete(devices)
    .where(or(lt(devices.lastSeenAt, cutoff), and(isNull(devices.lastSeenAt), lt(devices.firstSeenAt, cutoff))))
    .returning({ id: devices.id });
  if (removed.length) await releaseOrphanAddresses();
  if (removed.length) await logEvent({ label: "Cleanup", type: "changed", message: `${removed.length} devices not seen for ${days}+ days deleted from the portal` });
  revalidatePath("/devices");
  return removed.length;
}

/* ------------------------------ SNMP profiles ------------------------------ */

export async function addSnmpProfile(_: FormState, fd: FormData): Promise<FormState> {
  await requireUser();
  const fieldErrors: Record<string, string> = {};
  const name = field(fd, "name");
  const version = field(fd, "version") as "1" | "2c" | "3";
  const port = Number(field(fd, "port") || 161);
  if (!name) fieldErrors.name = "Give the profile a name, like “Switches v2c”.";
  if (!["1", "2c", "3"].includes(version)) fieldErrors.version = "Pick an SNMP version.";
  if (!Number.isInteger(port) || port < 1 || port > 65535) fieldErrors.port = "Enter a port between 1 and 65535.";
  const values = {
    name,
    version,
    port,
    priority: Number(field(fd, "priority") || 100),
    community: field(fd, "community"),
    username: field(fd, "username"),
    authProtocol: (field(fd, "authProtocol") || "none") as NonNullable<(typeof snmpProfiles.$inferInsert)["authProtocol"]>,
    authKey: field(fd, "authKey"),
    privProtocol: (field(fd, "privProtocol") || "none") as NonNullable<(typeof snmpProfiles.$inferInsert)["privProtocol"]>,
    privKey: field(fd, "privKey"),
  };
  if (version !== "3" && !values.community) fieldErrors.community = "Enter the community string.";
  if (version === "3") {
    if (!values.username) fieldErrors.username = "Enter the SNMPv3 user name.";
    if (values.authProtocol !== "none" && values.authKey.length < 8) fieldErrors.authKey = "SNMPv3 passwords are at least 8 characters.";
    if (values.privProtocol !== "none" && values.authProtocol === "none") fieldErrors.privProtocol = "Privacy needs an authentication protocol too.";
    if (values.privProtocol !== "none" && values.privKey.length < 8) fieldErrors.privKey = "SNMPv3 passwords are at least 8 characters.";
  }
  if (!Number.isInteger(values.priority)) fieldErrors.priority = "Enter a whole number.";
  if (Object.keys(fieldErrors).length) return { error: "Check the highlighted fields.", fieldErrors, values: echo(fd, ["community", "authKey", "privKey"]) };

  // Optional: test against a device right away.
  const testIp = field(fd, "testIp");
  let tested = "";
  if (testIp) {
    if (!isIPv4(testIp)) return { error: "Check the highlighted fields.", fieldErrors: { testIp: "Enter an IPv4 address, or leave it empty." }, values: echo(fd, ["community", "authKey", "privKey"]) };
    try {
      const sys = await getSystem(testIp, values, 3000);
      tested = ` ${testIp} answered as “${sys.sysName || sys.sysDescr.slice(0, 60)}”.`;
    } catch (err) {
      return { error: `${testIp} didn't answer with these settings (${(err as Error).message}). Nothing was saved. Re-enter the password fields and try again.`, fieldErrors: { testIp: "No answer." }, values: echo(fd, ["community", "authKey", "privKey"]) };
    }
  }

  await db().insert(snmpProfiles).values(values);
  // New credentials: let every device without SNMP try again.
  await db().update(devices).set({ snmpTriedAt: null }).where(isNull(devices.snmpProfileId));
  await requestJob("snmp-discover");
  revalidatePath("/settings", "layout");
  return { ok: `Profile “${name}” saved.${tested} Discovery runs within a few seconds.` };
}

export async function deleteSnmpProfile(id: number) {
  await requireUser();
  await db().delete(snmpProfiles).where(eq(snmpProfiles.id, id));
  revalidatePath("/settings", "layout");
}

/* ------------------------------ Jobs ------------------------------ */

async function requestJob(name: JobName) {
  await db()
    .insert(jobs)
    .values({ name, requestedAt: new Date() })
    .onConflictDoUpdate({ target: jobs.name, set: { requestedAt: sql`now()` } });
}

export async function runJobNow(name: string) {
  await requireUser();
  if (!JOB_NAMES.includes(name as JobName)) return;
  await requestJob(name as JobName);
  revalidatePath("/settings", "layout");
}

/* ------------------------------ Session ------------------------------ */

export async function signOut() {
  await endSession();
  redirect("/login");
}

/* ------------------------------ Portal settings ------------------------------ */

const IPV4_LIST = /^\s*(\d{1,3}(\.\d{1,3}){3})(\s*[,\s]\s*\d{1,3}(\.\d{1,3}){3})*\s*$/;

function validateSetting(key: string, value: string): string | null {
  const f = FIELD_BY_KEY.get(key);
  if (!f || value === "") return null;
  if (f.type === "number") {
    const n = Number(value);
    if (f.decimals ? !Number.isFinite(n) : !Number.isInteger(n)) return f.decimals ? "Enter a number." : "Enter a whole number.";
    if (f.min !== undefined && n < f.min) return `At least ${f.min}.`;
    if (f.max !== undefined && n > f.max) return `At most ${f.max}.`;
  }
  if (f.type === "choice" && !f.options?.some((o) => o.value === value)) return "Pick one of the options.";
  switch (key) {
    case "DNS_SERVERS":
      if (!IPV4_LIST.test(value) || !value.split(/[,\s]+/).filter(Boolean).every(isIPv4)) return "Enter IPv4 addresses separated by commas.";
      break;
    case "TCP_PROBE_PORTS":
    case "TLS_SCAN_PORTS":
      if (!value.split(/[,\s]+/).filter(Boolean).every((p) => /^\d+$/.test(p) && Number(p) > 0 && Number(p) < 65536)) return "Enter port numbers (1–65535) separated by commas.";
      break;
    case "AD_URL":
      if (!/^ldaps?:\/\/[^\s/]+(:\d+)?\/?$/i.test(value)) return "Start with ldaps:// or ldap://, like ldaps://dc01.corp.example.com:636.";
      break;
    case "UNIFI_URL":
      if (!/^https?:\/\/[^\s/]+(:\d+)?\/?$/i.test(value)) return "Start with https://, like https://10.0.0.5:8443 (self-hosted) or https://10.0.0.1 (UniFi OS).";
      break;
    case "AD_BASE_DN":
    case "AD_LOGIN_GROUP":
      if (!/(^|,)\s*(DC|OU|CN)=/i.test(value)) return "Enter a distinguished name, like DC=corp,DC=example,DC=com.";
      break;
    case "TIME_ZONE":
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: value });
      } catch {
        return "Not a time zone name. Use one like America/New_York, Europe/London or UTC.";
      }
      break;
    case "AD_COMPUTER_FILTER":
      if (!value.startsWith("(") || !value.endsWith(")")) return "LDAP filters are wrapped in parentheses, like (operatingSystem=*Server*).";
      {
        // Every "(" needs its ")", and the whole filter must be one group: (a)(b) needs (&(a)(b)) or (|(a)(b)).
        let depth = 0;
        for (let i = 0; i < value.length; i++) {
          depth += value[i] === "(" ? 1 : value[i] === ")" ? -1 : 0;
          if (depth < 0 || (depth === 0 && i < value.length - 1)) return "Check the parentheses: combine several conditions inside (&…) for all of them or (|…) for any of them.";
        }
        if (depth !== 0) return "Check the parentheses: each ( needs a matching ).";
      }
      break;
    case "SMTP_HOST":
      if (!/^[a-z0-9.-]+$/i.test(value)) return "Enter a host name or IP address, without https:// or a port.";
      break;
    case "SMTP_FROM": {
      const address = /<([^>]+)>\s*$/.exec(value)?.[1] ?? value;
      if (!EMAIL_RE.test(address.trim())) return "Enter an address like netmon@corp.example.com, or Network Monitor <netmon@corp.example.com>.";
      break;
    }
    case "PORTAL_URL":
      if (!/^https?:\/\/[^\s/]+(:\d+)?\/?$/i.test(value)) return "Enter the address you open the portal at, like https://netmon.corp.example.com:8080.";
      break;
  }
  return null;
}

export async function saveSettingsSection(section: SettingSection, _: FormState, fd: FormData): Promise<FormState> {
  await requireUser();
  const fields = SETTING_FIELDS.filter((f) => f.section === section);
  const updates: Record<string, string | null> = {};
  const fieldErrors: Record<string, string> = {};
  const values: Record<string, string> = {};

  for (const f of fields) {
    if (f.type === "bool") {
      updates[f.key] = fd.get(f.key) === "on" ? "true" : "false";
      values[f.key] = updates[f.key]!;
      continue;
    }
    if (f.type === "secret") {
      // Blank = keep what's saved. "Clear" removes it.
      if (fd.get(`${f.key}__clear`) === "on") updates[f.key] = "";
      else {
        const v = String(fd.get(f.key) ?? "");
        if (v) updates[f.key] = v;
      }
      continue;
    }
    const v = field(fd, f.key);
    values[f.key] = v;
    const err = validateSetting(f.key, v);
    if (err) fieldErrors[f.key] = err;
    else updates[f.key] = v;
  }
  if (Object.keys(fieldErrors).length) return { error: "Check the highlighted fields. Nothing was saved.", fieldErrors, values };

  await saveSettings(updates);
  revalidatePath("/settings", "layout");

  const testing = fd.get("intent") === "test";
  if (section === "ad" || section === "unifi") {
    const configured = section === "ad" ? config.ad.configured : config.unifi.configured;
    if (testing) {
      if (!configured) return { error: "Saved, but there's not enough here to connect yet.", values };
      try {
        if (section === "ad") {
          const computers = await fetchComputers();
          await requestJob("ad");
          return { ok: `Saved. Connected to Active Directory: ${computers.length} computer account${computers.length === 1 ? "" : "s"} match the filter. A sync starts within a few seconds.`, values };
        }
        const u = await fetchUnifi();
        await requestJob("unifi");
        return { ok: `Saved. Connected to UniFi: ${u.devices.length} devices and ${u.clients.length} clients. A sync starts within a few seconds.`, values };
      } catch (err) {
        return { error: `Saved, but the connection test failed: ${(err as Error).message}`, values };
      }
    }
    if (configured) await requestJob(section);
  }
  if (section === "notify" && testing) {
    if (!config.smtp.configured) return { error: "Saved, but the SMTP server and From address are both needed to send email.", values };
    try {
      await verifySmtp();
      return { ok: `Saved. Connected to ${config.smtp.host}:${config.smtp.port}${config.smtp.user ? ` and signed in as ${config.smtp.user}` : ""}. Use Send test on an email destination to check delivery.`, values };
    } catch (err) {
      return { error: `Saved, but the connection test failed: ${(err as Error).message}`, values };
    }
  }
  return { ok: "Saved. Changes apply within a few seconds.", values };
}

/* ------------------------------ SSH and configuration backups ------------------------------ */

/** Saves a device's SSH login and backup settings. Empty secret fields keep what is saved. */
export async function saveSshSettings(id: number, _: FormState, fd: FormData): Promise<FormState> {
  await requireUser();
  const fieldErrors: Record<string, string> = {};
  const port = Number(field(fd, "port") || 22);
  if (!Number.isInteger(port) || port < 1 || port > 65535) fieldErrors.port = "Ports run from 1 to 65535.";
  const username = field(fd, "username");
  const password = String(fd.get("password") ?? "");
  const privateKey = String(fd.get("privateKey") ?? "").trim();
  const passphrase = String(fd.get("passphrase") ?? "");
  const enablePassword = String(fd.get("enablePassword") ?? "");
  const backupEnabled = fd.get("backupEnabled") === "on";
  const hypervEnabled = fd.get("hypervEnabled") === "on";
  const backupCommands = String(fd.get("backupCommands") ?? "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");
  if (privateKey && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(privateKey)) fieldErrors.privateKey = "Paste the whole key, including the BEGIN and END lines.";
  const existing = (await db().select().from(deviceSsh).where(eq(deviceSsh.deviceId, id)).limit(1))[0];
  const hasSecret = Boolean(password || privateKey || existing?.password || existing?.privateKey);
  const needs = backupEnabled ? "Backups need" : "Listing Hyper-V VMs needs";
  if ((backupEnabled || hypervEnabled) && !username) fieldErrors.username = `${needs} a username.`;
  else if ((backupEnabled || hypervEnabled) && !hasSecret) fieldErrors.password = `${needs} a password or a private key.`;
  if (Object.keys(fieldErrors).length) return { fieldErrors, values: echo(fd, ["password", "privateKey", "passphrase", "enablePassword"]) };

  const set = {
    port,
    username,
    backupEnabled,
    hypervEnabled,
    backupCommands,
    updatedAt: new Date(),
    ...(password ? { password: encrypt(password) } : {}),
    ...(privateKey ? { privateKey: encrypt(privateKey), passphrase: passphrase ? encrypt(passphrase) : null } : passphrase ? { passphrase: encrypt(passphrase) } : {}),
    ...(enablePassword ? { enablePassword: encrypt(enablePassword) } : {}),
  };
  await db().insert(deviceSsh).values({ deviceId: id, ...set }).onConflictDoUpdate({ target: deviceSsh.deviceId, set });
  // First backup right away instead of waiting for tomorrow's run.
  const firstBackup = backupEnabled && !existing?.lastBackupAt;
  if (firstBackup) await requestJob("config-backup");
  // Hyper-V newly turned on: list the VMs now. Turned off: forget them.
  const hypervOn = hypervEnabled && !existing?.hypervEnabled;
  if (hypervOn) await requestJob("hyperv");
  if (!hypervEnabled && existing?.hypervEnabled) await db().delete(virtualMachines).where(eq(virtualMachines.hostDeviceId, id));
  revalidatePath(`/devices/${id}`);
  const ok = firstBackup && hypervOn ? "Saved. The first backup and the VM list start in a few seconds." : firstBackup ? "Saved. The first backup starts in a few seconds." : hypervOn ? "Saved. The VM list starts in a few seconds." : "Saved.";
  return { ok };
}

/** Removes the saved SSH login (username, password, key). Backups stop until a new one is saved. */
export async function forgetSshLogin(id: number) {
  await requireUser();
  await db()
    .update(deviceSsh)
    .set({ username: "", password: null, privateKey: null, passphrase: null, enablePassword: null, backupEnabled: false, hypervEnabled: false, updatedAt: new Date() })
    .where(eq(deviceSsh.deviceId, id));
  await db().delete(virtualMachines).where(eq(virtualMachines.hostDeviceId, id));
  revalidatePath(`/devices/${id}`);
}

/** Forgets the saved host key, so the next connection trusts whatever key the device presents. */
export async function forgetHostKey(id: number) {
  const user = await requireUser();
  const d = (await db().select().from(devices).where(eq(devices.id, id)).limit(1))[0];
  await db().update(deviceSsh).set({ hostKey: null, hostKeySavedAt: null }).where(eq(deviceSsh.deviceId, id));
  if (d) await logEvent({ deviceId: id, label: displayName(d), type: "access", message: `Saved SSH host key cleared by ${user.username}` });
  revalidatePath(`/devices/${id}`);
}

export async function backupNow(id: number): Promise<FormState> {
  await requireUser();
  const r = await backupDevice(id);
  revalidatePath(`/devices/${id}`);
  return r.ok ? { ok: r.message } : { error: r.message };
}

/** Lists a Hyper-V host's VMs now, instead of waiting for the next run. */
export async function hypervNow(id: number): Promise<FormState> {
  await requireUser();
  const r = await pollHypervHost(id);
  revalidatePath(`/devices/${id}`);
  return r.ok ? { ok: `VM list updated: ${r.message}` } : { error: r.message };
}

/* --------------------------- Internet monitor --------------------------- */

export async function addInternetTarget(_: FormState, fd: FormData): Promise<FormState> {
  await requireUser();
  const fieldErrors: Record<string, string> = {};
  const kind = field(fd, "kind");
  const role = field(fd, "role");
  const name = field(fd, "name");
  let host = field(fd, "host");
  const query = field(fd, "query");
  if (kind === "http" && host && !/^https?:\/\//i.test(host)) host = `https://${host}`;
  if (!name) fieldErrors.name = "Give the check a name.";
  if (!["ping", "dns", "http"].includes(kind)) fieldErrors.kind = "Pick a check type.";
  else {
    const bad = validTarget(kind, host);
    if (bad) fieldErrors.host = bad;
  }
  if (kind === "dns" && !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(query)) fieldErrors.query = "Enter a name to look up, like www.google.com.";
  if (role !== "local" && role !== "internet") fieldErrors.role = "Pick where this check sits.";
  if (Object.keys(fieldErrors).length) return { error: "Check the highlighted fields.", fieldErrors, values: echo(fd) };

  const [row] = await db()
    .select({ pos: sql<number>`coalesce(max(${internetTargets.position}), -1)::int + 1` })
    .from(internetTargets);
  await db()
    .insert(internetTargets)
    .values({ name, kind: kind as "ping" | "dns" | "http", role: role as "local" | "internet", host, query: kind === "dns" ? query : "", position: row?.pos ?? 0 });
  await requestJob("internet");
  revalidatePath("/internet");
  return { ok: `${name} added. It's checked within a few seconds.` };
}

export async function setInternetTargetEnabled(id: number, enabled: boolean) {
  await requireUser();
  await db().update(internetTargets).set({ enabled, ...(enabled ? {} : { lastOk: null, lastLatencyMs: null, lastError: null }) }).where(eq(internetTargets.id, id));
  revalidatePath("/internet");
}

export async function deleteInternetTarget(id: number) {
  await requireUser();
  await db().delete(internetTargets).where(eq(internetTargets.id, id));
  revalidatePath("/internet");
}

export async function addRecommendedInternetTargets(): Promise<FormState> {
  await requireUser();
  const n = await addRecommendedTargets();
  await requestJob("internet");
  revalidatePath("/internet");
  return n ? { ok: `Added ${n} recommended check${n === 1 ? "" : "s"}.` } : { ok: "All the recommended checks are already on the list." };
}

export async function checkInternetNow() {
  await requireUser();
  await requestJob("internet");
}

/* ------------------------------ Admin account ------------------------------ */

export async function changeAdminPassword(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const current = String(fd.get("current") ?? "");
  const next = String(fd.get("password") ?? "");
  const confirm = String(fd.get("confirm") ?? "");
  const admin = (await db().select().from(localUsers).orderBy(localUsers.id).limit(1))[0];
  if (!admin) return { error: "There's no local admin account yet." };

  const fieldErrors: Record<string, string> = {};
  if (!(await verifyPassword(current, admin.passwordHash))) {
    await new Promise((r) => setTimeout(r, 1000));
    fieldErrors.current = "That isn't the current password.";
  }
  const problem = passwordProblem(next, admin.username);
  if (problem) fieldErrors.password = problem;
  else if (next !== confirm) fieldErrors.confirm = "The two passwords don't match.";
  else if (next === current) fieldErrors.password = "Pick a password you haven't used here before.";
  if (Object.keys(fieldErrors).length) return { error: "Check the highlighted fields.", fieldErrors };

  await db()
    .update(localUsers)
    .set({ passwordHash: await hashPassword(next), sessionEpoch: sql`${localUsers.sessionEpoch} + 1`, passwordChangedAt: new Date() })
    .where(eq(localUsers.id, admin.id));
  forgetEpoch(admin.username);
  await logEvent({ label: admin.username, type: "access", message: `Admin password changed by ${user.username}. Other sessions of "${admin.username}" were signed out.` });
  // Keep the person who changed it signed in (their old session is now invalid).
  if (user.via === "local" && user.username === admin.username) await startSession(user);
  revalidatePath("/settings/account");
  return { ok: "Password changed. Every other session of the admin account was signed out." };
}

/* -------------------------------- Updates -------------------------------- */

export async function checkForUpdates(): Promise<FormState> {
  await requireUser();
  try {
    await requestCheck();
    return { ok: "Checking for new versions. This takes a few seconds." };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

export async function installUpdate(version: string): Promise<FormState> {
  const user = await requireUser();
  const status = await readStatus();
  if (!status?.latest || status.latest !== version) return { error: "That version isn't the newest one the updater found. Check again first." };
  if (compareVersions(version, APP_VERSION) <= 0) return { error: `${APP_VERSION} is already installed.` };
  await requestInstall(version, user.username);
  await logEvent({ label: "Updates", type: "changed", message: `Update to ${version} started by ${user.username}` });
  revalidatePath("/settings/updates");
  return { ok: `Installing ${version}. The portal restarts in a minute or two; this page reloads when it's back.` };
}

/* --------------------------------- HTTPS --------------------------------- */

const MAX_CERT_FILE = 256 * 1024;

/** An uploaded file's bytes; undefined when none was chosen. */
async function upload(fd: FormData, name: string): Promise<Buffer | undefined | "too big"> {
  const f = fd.get(name);
  if (!(f instanceof File) || f.size === 0) return undefined;
  if (f.size > MAX_CERT_FILE) return "too big";
  return Buffer.from(await f.arrayBuffer());
}

export async function installHttpsCertificate(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const [cert, key, chain] = await Promise.all([upload(fd, "cert"), upload(fd, "key"), upload(fd, "chain")]);
  const big = Object.entries({ cert, key, chain }).filter(([, v]) => v === "too big");
  if (big.length) return { error: "That file is too big for a certificate or key.", fieldErrors: Object.fromEntries(big.map(([k]) => [k, "Too big (256 KB at most)."])) };
  if (!cert) return { error: "Choose the certificate file.", fieldErrors: { cert: "Choose the certificate file." } };
  const r = await installCertificate({
    cert: cert as Buffer,
    key: key as Buffer | undefined,
    chain: chain as Buffer | undefined,
    password: String(fd.get("password") ?? ""),
    by: user.username,
  });
  if ("error" in r) return { error: r.error, fieldErrors: r.field ? { [r.field]: r.error } : undefined };
  await logEvent({ label: "HTTPS", type: "changed", message: `HTTPS certificate installed by ${user.username}` });
  revalidatePath("/settings", "layout");
  return { ok: r.ok };
}

export async function makeSelfSignedCertificate(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const { names, bad } = parseNames(field(fd, "names"));
  if (bad.length) return { error: "Check the names.", fieldErrors: { names: `Not a host name or IP address: ${bad.join(", ")}` }, values: echo(fd) };
  if (!names.length) return { error: "Check the names.", fieldErrors: { names: "Enter at least one host name or IP address." }, values: echo(fd) };
  if (names.length > 50) return { error: "Check the names.", fieldErrors: { names: "50 names at most." }, values: echo(fd) };
  try {
    await makeSelfSigned(names);
  } catch (err) {
    return { error: (err as Error).message, values: echo(fd) };
  }
  await logEvent({ label: "HTTPS", type: "changed", message: `New self-signed HTTPS certificate made by ${user.username} for ${names.join(", ")}` });
  revalidatePath("/settings", "layout");
  return { ok: "Made a new self-signed certificate. New connections use it within a few seconds: reload the page to see it." };
}

/* ------------------------------ Notifications ------------------------------ */

const NOTIFY_PATH = "/settings/notifications";

/** Validates the channel form. `existing` is the channel being edited (a blank URL keeps its saved one). */
function readChannel(fd: FormData, existing?: NotificationChannel) {
  const fieldErrors: Record<string, string> = {};
  const name = field(fd, "name");
  const kind = existing?.kind ?? field(fd, "kind");
  if (!name) fieldErrors.name = "Give it a name, like “IT team” or “Teams: #network”.";
  if (kind !== "email" && kind !== "webhook") fieldErrors.kind = "Pick email or webhook.";

  let recipients = "";
  let url: string | null | undefined;
  let format: ChannelFormat = "json";
  if (kind === "email") {
    const list = parseRecipients(field(fd, "recipients"));
    const bad = list.filter((a) => !EMAIL_RE.test(a));
    if (!list.length) fieldErrors.recipients = "Enter at least one email address.";
    else if (bad.length) fieldErrors.recipients = `Not an email address: ${bad.slice(0, 3).join(", ")}`;
    else if (list.length > 50) fieldErrors.recipients = "At most 50 addresses. Use a distribution group for more.";
    recipients = list.join(", ");
  } else if (kind === "webhook") {
    const raw = field(fd, "url");
    if (raw) {
      try {
        const u = new URL(raw);
        if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
        url = encrypt(u.toString());
      } catch {
        fieldErrors.url = "Enter the full address, starting with https://.";
      }
    } else if (!existing?.url) fieldErrors.url = "Paste the webhook URL.";
    const f = field(fd, "format");
    if (FORMAT_OPTIONS.some((o) => o.value === f)) format = f as ChannelFormat;
    else fieldErrors.format = "Pick what to send.";
    // Discord refuses any other body (Slack's works too, but only at …/slack).
    if (format === "json" || format === "text" || format === "teams") {
      let target = raw;
      if (!target && existing?.url) {
        try {
          target = channelUrl(existing);
        } catch {
          // Unreadable saved URL: sending will say so.
        }
      }
      if (isDiscordWebhook(target)) fieldErrors.format = "That's a Discord webhook: pick Discord.";
    }
  }

  const types = fd.getAll("types").map(String).filter((t): t is EventType => (CHANNEL_TYPE_VALUES as string[]).includes(t));
  if (!types.length) fieldErrors.types = "Pick at least one kind of event.";
  const minSeverity = field(fd, "minSeverity");
  if (!SEVERITY_OPTIONS.some((o) => o.value === minSeverity)) fieldErrors.minSeverity = "Pick which events to send.";
  const groupSec = Number(field(fd, "groupSec"));
  if (!GROUP_OPTIONS.some((o) => Number(o.value) === groupSec)) fieldErrors.groupSec = "Pick when to send.";
  const kindMode = field(fd, "kindMode") as KindMode;
  if (!KIND_MODE_OPTIONS.some((o) => o.value === kindMode)) fieldErrors.kindMode = "Pick which devices to send about.";
  const deviceKinds = fd.getAll("deviceKinds").map(String).filter((k): k is DeviceKind => (DEVICE_KINDS as readonly string[]).includes(k));
  if (kindMode !== "all" && !deviceKinds.length) fieldErrors.deviceKinds = kindMode === "only" ? "Pick the device types to send about." : "Pick the device types to leave out.";

  const tagMode = field(fd, "tagMode") as KindMode;
  if (!TAG_MODE_OPTIONS.some((o) => o.value === tagMode)) fieldErrors.tagMode = "Pick which tags to send about.";
  const tags = cleanTags(field(fd, "tags").split(","));
  if (tagMode !== "all" && !tags.length) fieldErrors.tags = tagMode === "only" ? "Enter the tags to send about." : "Enter the tags to leave out.";

  // Checkboxes come back as repeated entries: echo them as one comma-separated value.
  const values = { ...echo(fd, ["types", "deviceKinds", "url"]), types: types.join(","), deviceKinds: deviceKinds.join(",") };
  if (Object.keys(fieldErrors).length) return { error: "Check the highlighted fields. Nothing was saved.", fieldErrors, values } as const;
  return {
    row: { name, kind: kind as "email" | "webhook", recipients, format, types, minSeverity: minSeverity as "info" | "warn" | "bad", groupSec, kindMode, deviceKinds: kindMode === "all" ? [] : deviceKinds, tagMode, tags: tagMode === "all" ? [] : tags, ...(url !== undefined ? { url } : {}) },
  } as const;
}

export async function saveNotificationChannel(id: number | null, _: FormState, fd: FormData): Promise<FormState> {
  await requireUser();
  const existing = id ? (await db().select().from(notificationChannels).where(eq(notificationChannels.id, id)))[0] : undefined;
  if (id && !existing) return { error: "That destination was removed." };
  const r = readChannel(fd, existing);
  if ("error" in r) return r;
  // Spelled the way devices already have them, so the channel reads the same as the device list.
  const row = { ...r.row, tags: await canonicalTags(r.row.tags) };

  if (existing) {
    // A changed URL or address list gets a clean slate: old failures were about the old one.
    await db()
      .update(notificationChannels)
      .set({ ...row, ...(row.url || row.recipients !== existing.recipients ? { failures: 0, lastError: null, lastOk: null } : {}) })
      .where(eq(notificationChannels.id, existing.id));
  } else {
    // Starts at the newest event, so the history isn't sent.
    await db().insert(notificationChannels).values({ ...row, lastEventId: await latestEventId() });
  }
  revalidatePath("/settings", "layout");
  return { ok: existing ? `${r.row.name} saved.` : `${r.row.name} added. New events are sent from now on; use Send test to check it.` };
}

export async function setNotificationChannelEnabled(id: number, enabled: boolean) {
  await requireUser();
  // Resuming skips what happened while paused, and gives failed sends a fresh start.
  await db()
    .update(notificationChannels)
    .set(enabled ? { enabled, lastEventId: await latestEventId(), failures: 0 } : { enabled })
    .where(eq(notificationChannels.id, id));
  revalidatePath("/settings", "layout");
}

export async function deleteNotificationChannel(id: number) {
  await requireUser();
  await db().delete(notificationChannels).where(eq(notificationChannels.id, id));
  revalidatePath("/settings", "layout");
}

export async function testNotificationChannel(id: number): Promise<FormState> {
  await requireUser();
  const [ch] = await db().select().from(notificationChannels).where(eq(notificationChannels.id, id));
  if (!ch) return { error: "That destination was removed." };
  try {
    const result = await deliver(ch, testEvents(ch));
    await db().update(notificationChannels).set({ lastOk: true, lastError: null, failures: 0, lastAttemptAt: new Date() }).where(eq(notificationChannels.id, id));
    revalidatePath(NOTIFY_PATH);
    return { ok: `Test sent to ${ch.name}. ${result}.` };
  } catch (err) {
    return { error: `Test to ${ch.name} failed: ${(err as Error).message}` };
  }
}

/* ------------------------------ Interface alerts ------------------------------ */

/** Turns alerts on or off for one port; null goes back to automatic (described ports and LAGs). */
export async function setInterfaceWatch(id: number, watch: boolean | null) {
  await requireUser();
  const [row] = await db().update(interfaces).set({ watch }).where(eq(interfaces.id, id)).returning({ deviceId: interfaces.deviceId });
  if (row) revalidatePath(`/devices/${row.deviceId}`);
}
