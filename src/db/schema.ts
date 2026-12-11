/**
 * Database schema (Drizzle). Column names are snake_case in Postgres (see drizzle.config.ts casing).
 * After editing: `npm run db:generate` to write a migration into ./drizzle. The server applies
 * pending migrations on boot.
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, doublePrecision, index, integer, pgTable, real, serial, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

import type { DeviceKind } from "../lib/kinds";

export { DEVICE_KINDS, type DeviceKind } from "../lib/kinds";

const tz = { withTimezone: true } as const;

export type DeviceStatus = "up" | "down" | "unknown";
export type DeviceSource = "scan" | "manual" | "ad" | "unifi" | "snmp" | "hyperv";

/** Networks to sweep for new devices. */
export const subnets = pgTable("subnets", {
  id: serial().primaryKey(),
  cidr: text().notNull().unique(),
  name: text().notNull().default(""),
  vlan: integer(),
  scanEnabled: boolean().notNull().default(true),
  scanIntervalMin: integer().notNull().default(30),
  /** Set by "Scan now"; the scheduler picks it up within a few seconds. */
  scanRequestedAt: timestamp(tz),
  lastScanAt: timestamp(tz),
  lastScanFound: integer(),
  lastScanMs: integer(),
  createdAt: timestamp(tz).notNull().defaultNow(),
});

/** SNMP credentials. Discovery tries them in priority order against devices with no profile yet. */
export const snmpProfiles = pgTable("snmp_profiles", {
  id: serial().primaryKey(),
  name: text().notNull(),
  version: text().$type<"1" | "2c" | "3">().notNull().default("2c"),
  community: text().notNull().default(""),
  username: text().notNull().default(""),
  authProtocol: text().$type<"none" | "md5" | "sha" | "sha256" | "sha512">().notNull().default("none"),
  authKey: text().notNull().default(""),
  privProtocol: text().$type<"none" | "des" | "aes" | "aes256b" | "aes256r">().notNull().default("none"),
  privKey: text().notNull().default(""),
  port: integer().notNull().default(161),
  priority: integer().notNull().default(100),
  createdAt: timestamp(tz).notNull().defaultNow(),
});

export const devices = pgTable(
  "devices",
  {
    id: serial().primaryKey(),
    ip: text().notNull().unique(),
    /** Display name set by a person. Falls back to hostname / sysName / IP. */
    name: text(),
    hostname: text(),
    mac: text(),
    vendor: text(),
    kind: text().$type<DeviceKind>().notNull().default("unknown"),
    /** A person picked the kind: integrations stop changing it. */
    kindLocked: boolean().notNull().default(false),
    os: text(),
    model: text(),
    firmware: text(),
    notes: text().notNull().default(""),
    sources: text().array().$type<DeviceSource[]>().notNull().default(sql`'{}'::text[]`),
    subnetId: integer().references(() => subnets.id, { onDelete: "set null" }),

    // Reachability (ping)
    monitored: boolean().notNull().default(true),
    status: text().$type<DeviceStatus>().notNull().default("unknown"),
    failCount: integer().notNull().default(0),
    latencyMs: real(),
    statusChangedAt: timestamp(tz),
    lastCheckedAt: timestamp(tz),
    lastSeenAt: timestamp(tz),
    firstSeenAt: timestamp(tz).notNull().defaultNow(),

    // SNMP
    snmpProfileId: integer().references(() => snmpProfiles.id, { onDelete: "set null" }),
    snmpTriedAt: timestamp(tz),
    snmpPolledAt: timestamp(tz),
    snmpError: text(),
    sysName: text(),
    sysDescr: text(),
    sysLocation: text(),
    sysContact: text(),
    sysObjectId: text(),
    uptimeSec: bigint({ mode: "number" }),

    // Active Directory
    adDn: text(),
    adSeenAt: timestamp(tz),
    adLastLogonAt: timestamp(tz),

    // UniFi
    unifiId: text(),
    unifiState: text(),
    unifiClients: integer(),
    unifiSeenAt: timestamp(tz),

    // Where it plugs in: switch + port from an SNMP forwarding table, or the UniFi uplink.
    uplinkDeviceId: integer(),
    uplinkPort: text(),
    uplinkSeenAt: timestamp(tz),

    /**
     * Another address of the same box (a firewall's VLAN interfaces): the device this row belongs to.
     * Merged rows stay so scans don't re-add them, but lists, counts, ping and SNMP skip them.
     */
    mergedIntoId: integer(),
    /** A person separated this address: automatic merging leaves it alone. */
    noMerge: boolean().notNull().default(false),
  },
  (t) => [index().on(t.mac), index().on(t.status), index().on(t.subnetId), index().on(t.mergedIntoId)],
);

/** One row per ping. Pruned after RETENTION_DAYS. `latencyMs` null = no reply. */
export const pingSamples = pgTable(
  "ping_samples",
  {
    deviceId: integer()
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    at: timestamp(tz).notNull().defaultNow(),
    latencyMs: real(),
  },
  (t) => [index().on(t.deviceId, t.at), index().on(t.at)],
);

/** SNMP interfaces (ifTable + ifXTable) with the last counter values and computed rates. */
export const interfaces = pgTable(
  "interfaces",
  {
    id: serial().primaryKey(),
    deviceId: integer()
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    ifIndex: integer().notNull(),
    name: text().notNull().default(""),
    alias: text().notNull().default(""),
    descr: text().notNull().default(""),
    type: integer(),
    speedMbps: integer(),
    mac: text(),
    adminUp: boolean(),
    operUp: boolean(),
    inOctets: bigint({ mode: "number" }),
    outOctets: bigint({ mode: "number" }),
    inErrors: bigint({ mode: "number" }),
    outErrors: bigint({ mode: "number" }),
    inBps: real(),
    outBps: real(),
    polledAt: timestamp(tz),
  },
  (t) => [uniqueIndex().on(t.deviceId, t.ifIndex)],
);

export const interfaceSamples = pgTable(
  "interface_samples",
  {
    interfaceId: integer()
      .notNull()
      .references(() => interfaces.id, { onDelete: "cascade" }),
    at: timestamp(tz).notNull().defaultNow(),
    inBps: real(),
    outBps: real(),
  },
  (t) => [index().on(t.interfaceId, t.at), index().on(t.at)],
);

export type MetricGroup = "cpu" | "memory" | "swap" | "filesystem" | "disk" | "raid" | "volume" | "fan" | "temperature";
export type MetricUnit = "%" | "C" | "rpm";
export type MetricStatus = "ok" | "warn" | "bad" | "unknown";

/**
 * SNMP health readings beyond interfaces (HOST-RESOURCES, UCD, vendor MIBs such as QNAP's): the
 * latest value of each, one row per thing measured. Capacity metrics (memory, volumes) keep the
 * percent used in `value` and the sizes in `used`/`total` bytes.
 */
export const deviceMetrics = pgTable(
  "device_metrics",
  {
    id: serial().primaryKey(),
    deviceId: integer()
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    /** Stable within the device across polls: "cpu", "memory", "disk:<serial>", "volume:data". */
    key: text().notNull(),
    group: text().$type<MetricGroup>().notNull(),
    label: text().notNull(),
    /** Model, RAID level, mount point: shown under the label. */
    detail: text().notNull().default(""),
    value: doublePrecision(),
    unit: text().$type<MetricUnit>(),
    used: doublePrecision(),
    total: doublePrecision(),
    status: text().$type<MetricStatus>().notNull().default("unknown"),
    /** What the device itself says ("Good", "Ready", "Abnormal"). */
    statusText: text().notNull().default(""),
    polledAt: timestamp(tz).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.deviceId, t.key)],
);

export const metricSamples = pgTable(
  "metric_samples",
  {
    metricId: integer()
      .notNull()
      .references(() => deviceMetrics.id, { onDelete: "cascade" }),
    at: timestamp(tz).notNull().defaultNow(),
    value: doublePrecision().notNull(),
  },
  (t) => [index().on(t.metricId, t.at), index().on(t.at)],
);

/** MAC addresses learned on switch ports (BRIDGE-MIB / Q-BRIDGE-MIB). Replaced on every walk. */
export const fdbEntries = pgTable(
  "fdb_entries",
  {
    switchDeviceId: integer()
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    mac: text().notNull(),
    vlan: integer(),
    ifIndex: integer(),
    port: text(),
    seenAt: timestamp(tz).notNull().defaultNow(),
  },
  (t) => [index().on(t.mac), index().on(t.switchDeviceId)],
);

export const events = pgTable(
  "events",
  {
    id: serial().primaryKey(),
    at: timestamp(tz).notNull().defaultNow(),
    deviceId: integer().references(() => devices.id, { onDelete: "set null" }),
    /** Device name at the time, so the log still reads well after a device is deleted. */
    label: text().notNull().default(""),
    type: text().$type<"down" | "up" | "new" | "changed" | "job" | "access" | "health">().notNull(),
    severity: text().$type<"info" | "ok" | "warn" | "bad">().notNull().default("info"),
    message: text().notNull(),
  },
  (t) => [index().on(t.at), index().on(t.deviceId, t.at)],
);

/** Background job bookkeeping: last run, result, and "Run now" requests from the portal. */
export const jobs = pgTable("jobs", {
  name: text().primaryKey(),
  requestedAt: timestamp(tz),
  startedAt: timestamp(tz),
  finishedAt: timestamp(tz),
  ok: boolean(),
  message: text(),
  durationMs: integer(),
});

/**
 * Settings edited in the portal, keyed by the same name as the environment variable they replace
 * (DNS_SERVERS, AD_URL…). A row here wins over the environment. Secrets are stored encrypted
 * (see src/lib/settings-store.ts).
 */
/**
 * Local sign-in accounts (the admin created on the first-run setup page). Passwords are scrypt
 * hashes. Bumping sessionEpoch signs out every session of that account (after a password change).
 */
export const localUsers = pgTable("local_users", {
  id: serial().primaryKey(),
  username: text().notNull().unique(),
  passwordHash: text().notNull(),
  sessionEpoch: integer().notNull().default(0),
  createdAt: timestamp(tz).notNull().defaultNow(),
  passwordChangedAt: timestamp(tz).notNull().defaultNow(),
  lastLoginAt: timestamp(tz),
});

export type LocalUser = typeof localUsers.$inferSelect;

export const settings = pgTable("settings", {
  key: text().primaryKey(),
  value: text().notNull(),
  updatedAt: timestamp(tz).notNull().defaultNow(),
});

/** IEEE MAC address registry (MA-L, MA-M, MA-S), refreshed by the "oui" job. Prefix: 6, 7 or 9 hex digits. */
export const ouiVendors = pgTable("oui_vendors", {
  prefix: text().primaryKey(),
  vendor: text().notNull(),
});

/**
 * SSH access to one device: credentials for the terminal and configuration backups. Secrets are
 * encrypted like portal settings (enc:v1, AES-256-GCM under SESSION_SECRET).
 */
export const deviceSsh = pgTable("device_ssh", {
  deviceId: integer()
    .primaryKey()
    .references(() => devices.id, { onDelete: "cascade" }),
  port: integer().notNull().default(22),
  username: text().notNull().default(""),
  password: text(),
  privateKey: text(),
  passphrase: text(),
  /** Answers the "enable" password prompt during backups (Cisco and similar). Empty = the login password. */
  enablePassword: text(),
  /** SHA256 host key fingerprint, saved on the first connection. A different key is refused until a person clears it. */
  hostKey: text(),
  hostKeySavedAt: timestamp(tz),
  backupEnabled: boolean().notNull().default(false),
  /** One command per line, run in an interactive shell. Empty = the default for the vendor. */
  backupCommands: text().notNull().default(""),
  lastBackupAt: timestamp(tz),
  lastBackupOk: boolean(),
  lastBackupMessage: text(),
  /** Hyper-V host: list its virtual machines over SSH (PowerShell Get-VM) on the hyperv job. */
  hypervEnabled: boolean().notNull().default(false),
  lastHypervAt: timestamp(tz),
  lastHypervOk: boolean(),
  lastHypervMessage: text(),
  updatedAt: timestamp(tz).notNull().defaultNow(),
});

export type VmState = "running" | "off" | "saved" | "paused" | "starting" | "stopping" | "saving" | "pausing" | "resuming" | "other";

/**
 * Virtual machines reported by Hyper-V hosts (Get-VM over SSH). One row per VM per host, keyed by
 * the VM's GUID, so a renamed VM keeps its row. A VM that moves to another host (live migration)
 * gets a row there and its old one is removed on the old host's next poll.
 */
export const virtualMachines = pgTable(
  "virtual_machines",
  {
    id: serial().primaryKey(),
    hostDeviceId: integer()
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    /** Hyper-V VM GUID. */
    vmId: text().notNull(),
    name: text().notNull(),
    state: text().$type<VmState>().notNull().default("other"),
    /** What Hyper-V calls the state ("Running", "Off", "Saved"…). */
    stateText: text().notNull().default(""),
    /** "Operating normally", "Ok", or a problem the host reports. */
    status: text().notNull().default(""),
    uptimeSec: bigint({ mode: "number" }),
    cpuCount: integer(),
    /** Percent of the VM's virtual processors in use, as Hyper-V averages it. */
    cpuUsage: real(),
    memoryAssigned: bigint({ mode: "number" }),
    memoryStartup: bigint({ mode: "number" }),
    memoryDemand: bigint({ mode: "number" }),
    dynamicMemory: boolean(),
    generation: integer(),
    version: text(),
    /** Integration services heartbeat: "OkApplicationsHealthy", "LostCommunication", "NoContact"… Null when it's off. */
    heartbeat: text(),
    /** Replication health: "Normal", "Warning", "Critical", or "NotApplicable". */
    replication: text(),
    checkpoints: integer(),
    /** Total size of the virtual hard disk files, and what they can grow to. */
    diskBytes: bigint({ mode: "number" }),
    diskMaxBytes: bigint({ mode: "number" }),
    macs: text().array().notNull().default(sql`'{}'::text[]`),
    ips: text().array().notNull().default(sql`'{}'::text[]`),
    switches: text().array().notNull().default(sql`'{}'::text[]`),
    notes: text().notNull().default(""),
    /** The device in the inventory that is this VM, matched by MAC or IP. */
    guestDeviceId: integer().references(() => devices.id, { onDelete: "set null" }),
    firstSeenAt: timestamp(tz).notNull().defaultNow(),
    seenAt: timestamp(tz).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.hostDeviceId, t.vmId), index().on(t.guestDeviceId)],
);

/** Saved configurations: a new row only when the configuration changed. */
export const configBackups = pgTable(
  "config_backups",
  {
    id: serial().primaryKey(),
    deviceId: integer()
      .notNull()
      .references(() => devices.id, { onDelete: "cascade" }),
    at: timestamp(tz).notNull().defaultNow(),
    content: text().notNull(),
    /** Hash of the content without lines that change on their own (timestamps, byte counts). */
    hash: text().notNull(),
    bytes: integer().notNull(),
    /** Lines added and removed since the previous version. */
    added: integer().notNull().default(0),
    removed: integer().notNull().default(0),
  },
  (t) => [index().on(t.deviceId, t.at)],
);

/**
 * Internet monitor. Each target is one check: a ping, a DNS lookup or an HTTPS request. "local"
 * targets (the firewall) sit on this side of the ISP; "internet" targets beyond it. Comparing the two
 * tells an ISP outage from a problem on the local network.
 */
export const internetTargets = pgTable("internet_targets", {
  id: serial().primaryKey(),
  name: text().notNull(),
  kind: text().$type<"ping" | "dns" | "http">().notNull(),
  role: text().$type<"local" | "internet">().notNull(),
  /** IP or host to ping, DNS server to ask, or URL to fetch. */
  host: text().notNull(),
  /** DNS checks: the name to look up. */
  query: text().notNull().default(""),
  enabled: boolean().notNull().default(true),
  position: integer().notNull().default(0),
  lastOk: boolean(),
  lastLatencyMs: real(),
  lastCheckedAt: timestamp(tz),
  lastError: text(),
  /** HTTPS checks against a trace endpoint: the public IP seen, and since when. */
  detail: text(),
  detailChangedAt: timestamp(tz),
  createdAt: timestamp(tz).notNull().defaultNow(),
});

export const internetSamples = pgTable(
  "internet_samples",
  {
    targetId: integer()
      .notNull()
      .references(() => internetTargets.id, { onDelete: "cascade" }),
    at: timestamp(tz).notNull().defaultNow(),
    ok: boolean().notNull(),
    latencyMs: real(),
  },
  (t) => [index().on(t.targetId, t.at), index().on(t.at)],
);

/** One row per outage: open while endedAt is null. */
export const internetOutages = pgTable(
  "internet_outages",
  {
    id: serial().primaryKey(),
    kind: text().$type<"internet" | "local" | "dns">().notNull(),
    startedAt: timestamp(tz).notNull(),
    endedAt: timestamp(tz),
    detail: text().notNull().default(""),
  },
  (t) => [index().on(t.startedAt)],
);

export type EventType = (typeof events.$inferSelect)["type"];
export type EventSeverity = (typeof events.$inferSelect)["severity"];
export type ChannelFormat = "json" | "teams" | "slack" | "text";

/**
 * Where notifications go: an email list (sent through the SMTP server in Settings → Notifications)
 * or a webhook. The notify job reads new rows from the event log, keeps the ones this channel wants,
 * and sends them as one message. lastEventId is how far it has read, so nothing is sent twice and a
 * failed send is retried with everything that piled up in the meantime.
 */
export const notificationChannels = pgTable("notification_channels", {
  id: serial().primaryKey(),
  name: text().notNull(),
  kind: text().$type<"email" | "webhook">().notNull(),
  /** Email: addresses, comma separated. */
  recipients: text().notNull().default(""),
  /** Webhook: the URL, encrypted (Teams and Slack URLs carry their own secret). */
  url: text(),
  /** Webhook: the body to send. */
  format: text().$type<ChannelFormat>().notNull().default("json"),
  /** Event types to send. */
  types: text().array().$type<EventType[]>().notNull().default(sql`'{down,up,health}'::text[]`),
  /** Lowest severity to send: "info" sends everything, recoveries included; "warn" problems only; "bad" serious problems only. */
  minSeverity: text().$type<"info" | "warn" | "bad">().notNull().default("info"),
  /**
   * Which devices' events to send, by device type: "all", "only" the types in deviceKinds, or
   * everything "except" them. Events about no device (internet, jobs) always pass this filter.
   */
  kindMode: text().$type<"all" | "only" | "except">().notNull().default("all"),
  deviceKinds: text().array().$type<DeviceKind[]>().notNull().default(sql`'{}'::text[]`),
  /** Wait this long after the first event so a burst (a switch going down) goes out as one message. */
  groupSec: integer().notNull().default(60),
  enabled: boolean().notNull().default(true),
  lastEventId: integer().notNull().default(0),
  lastSentAt: timestamp(tz),
  lastAttemptAt: timestamp(tz),
  lastOk: boolean(),
  lastError: text(),
  /** Failed sends in a row: retries back off from 1 to 15 minutes. */
  failures: integer().notNull().default(0),
  createdAt: timestamp(tz).notNull().defaultNow(),
});

export type NotificationChannel = typeof notificationChannels.$inferSelect;

export type InternetTarget = typeof internetTargets.$inferSelect;
export type InternetOutage = typeof internetOutages.$inferSelect;

export type Device = typeof devices.$inferSelect;
export type DeviceSsh = typeof deviceSsh.$inferSelect;
export type ConfigBackup = typeof configBackups.$inferSelect;
export type Subnet = typeof subnets.$inferSelect;
export type SnmpProfile = typeof snmpProfiles.$inferSelect;
export type Interface = typeof interfaces.$inferSelect;
export type Event = typeof events.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type DeviceMetric = typeof deviceMetrics.$inferSelect;
export type VirtualMachine = typeof virtualMachines.$inferSelect;
