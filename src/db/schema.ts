/**
 * Database schema (Drizzle). Column names are snake_case in Postgres (see drizzle.config.ts casing).
 * After editing: `npm run db:generate` to write a migration into ./drizzle. The server applies
 * pending migrations on boot.
 */
import { sql } from "drizzle-orm";
import { bigint, bigserial, boolean, doublePrecision, index, integer, pgTable, real, serial, smallint, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

import type { DeviceKind } from "../lib/kinds";

export { DEVICE_KINDS, type DeviceKind } from "../lib/kinds";

const tz = { withTimezone: true } as const;

export type DeviceStatus = "up" | "down" | "unknown";
export type DeviceSource = "scan" | "manual" | "ad" | "unifi" | "snmp" | "hyperv";
/** Why a device is hidden: "mac" = a person hid its MAC address, "kind" = its type isn't monitored. */
export type DeviceHiddenReason = "mac" | "kind";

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
    /** Labels a person gives ("Building A", "Critical"): filters, bulk changes and notifications use them. */
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    sources: text().array().$type<DeviceSource[]>().notNull().default(sql`'{}'::text[]`),
    subnetId: integer().references(() => subnets.id, { onDelete: "set null" }),

    // Reachability (ping)
    /**
     * Whether it is checked (ping, SNMP polling, alerts). Worked out by src/lib/monitoring.ts from
     * `hidden`, `monitorOverride` and the device types picked in Settings → Monitored devices, so
     * don't set it directly.
     */
    monitored: boolean().notNull().default(true),
    /** A person's choice for this device: true = always monitor, false = never, null = follow the device-type rule. */
    monitorOverride: boolean(),
    /** Left out of lists and not monitored (see DeviceHiddenReason). Worked out with `monitored`; discovery still runs on it. */
    hidden: text().$type<DeviceHiddenReason>(),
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
  (t) => [index().on(t.mac), index().on(t.status), index().on(t.subnetId), index().on(t.mergedIntoId), index().using("gin", t.tags)],
);

/**
 * MAC addresses a person hid: whatever IP they turn up at, the device is left out of lists and not
 * monitored. Kept apart from devices so a hidden device stays hidden after a DHCP change, or after
 * its row is deleted and a scan finds it again.
 */
export const hiddenMacs = pgTable("hidden_macs", {
  mac: text().primaryKey(),
  /** The device's name when it was hidden, for the list in Settings. */
  label: text().notNull().default(""),
  hiddenBy: text().notNull().default(""),
  hiddenAt: timestamp(tz).notNull().defaultNow(),
});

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
    inDiscards: bigint({ mode: "number" }),
    outDiscards: bigint({ mode: "number" }),
    inPkts: bigint({ mode: "number" }),
    outPkts: bigint({ mode: "number" }),
    /** ifLastChange: sysUpTime ticks at the last link change. */
    lastChange: bigint({ mode: "number" }),
    duplex: text().$type<"half" | "full">(),
    inBps: real(),
    outBps: real(),
    polledAt: timestamp(tz),
    /** Alerts for this port: true/false when a person chose, null = automatic (it has a description, or it's a LAG). */
    watch: boolean(),
    /** Alert state, kept between polls (src/poller/interface-alerts.ts). */
    operChangedAt: timestamp(tz),
    /** Link changes in the last hour, for flap detection. */
    changeTimes: timestamp(tz).array().notNull().default(sql`'{}'::timestamptz[]`),
    flapping: boolean().notNull().default(false),
    utilHighSince: timestamp(tz),
    utilAlerted: boolean().notNull().default(false),
    errorsAlerted: boolean().notNull().default(false),
    discardsAlerted: boolean().notNull().default(false),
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

export type MetricGroup = "cpu" | "memory" | "swap" | "filesystem" | "disk" | "raid" | "volume" | "fan" | "temperature" | "ups" | "supply" | "printer";
export type MetricUnit = "%" | "C" | "rpm" | "min";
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
    type: text().$type<"down" | "up" | "new" | "changed" | "job" | "access" | "health" | "interface" | "service" | "certificate" | "address" | "log">().notNull(),
    severity: text().$type<"info" | "ok" | "warn" | "bad">().notNull().default("info"),
    message: text().notNull(),
    /** More lines when one isn't enough: the changed lines of a configuration, a syslog message. Shown folded. */
    detail: text(),
    /** A portal path that shows more ("/devices/4/configs/12"). Notifications link here instead of the device. */
    href: text(),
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
export type ChannelFormat = "json" | "teams" | "slack" | "discord" | "text";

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
  /** Webhook: the URL, encrypted (Teams, Slack and Discord URLs carry their own secret). */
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
  /** Same idea for tags: all devices, only ones with any of `tags`, or all except those. */
  tagMode: text().$type<"all" | "only" | "except">().notNull().default("all"),
  tags: text().array().notNull().default(sql`'{}'::text[]`),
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

export type ServiceKind = "http" | "tcp" | "dns" | "ldap";
export type ServiceStatus = "up" | "down" | "unknown";

/**
 * Service checks: is the thing on the device working, not just the device answering ping. A web
 * page that returns the right status (and text), a TCP port that accepts connections, a DNS server
 * that answers, a domain controller that accepts the directory account's bind. A check goes down
 * after two failures in a row and comes back up on the first success; both are logged as events.
 */
export const serviceChecks = pgTable(
  "service_checks",
  {
    id: serial().primaryKey(),
    /** The device it runs on, for its address, its page and notification filters. Optional for outside services. */
    deviceId: integer().references(() => devices.id, { onDelete: "cascade" }),
    name: text().notNull(),
    kind: text().$type<ServiceKind>().notNull(),
    /** http: the URL. tcp, dns and ldap: host name or IP; empty means the device's address. */
    target: text().notNull().default(""),
    /** tcp: the port. ldap: 389 (ldap://) or 636 (LDAPS). */
    port: integer(),
    /** dns: the name to look up. */
    query: text().notNull().default(""),
    /** http: text the page must contain. dns: an address the name must resolve to. Empty: anything. */
    expect: text().notNull().default(""),
    /** http: status codes that count as working, as ranges ("200-299, 401"). */
    statuses: text().notNull().default("200-399"),
    /** https and ldaps: fail when the certificate isn't trusted. Off by default: internal sites are often self-signed. */
    verifyTls: boolean().notNull().default(false),
    intervalSec: integer().notNull().default(60),
    enabled: boolean().notNull().default(true),
    status: text().$type<ServiceStatus>().notNull().default("unknown"),
    /** Failures in a row; down at two. */
    failures: integer().notNull().default(0),
    statusChangedAt: timestamp(tz),
    lastCheckedAt: timestamp(tz),
    lastLatencyMs: real(),
    lastError: text(),
    /** What the last check saw: "HTTP 200", "10.0.0.5", "DC01.corp.example.com". */
    lastDetail: text(),
    createdAt: timestamp(tz).notNull().defaultNow(),
  },
  (t) => [index().on(t.deviceId)],
);

export const serviceSamples = pgTable(
  "service_samples",
  {
    checkId: integer()
      .notNull()
      .references(() => serviceChecks.id, { onDelete: "cascade" }),
    at: timestamp(tz).notNull().defaultNow(),
    ok: boolean().notNull(),
    latencyMs: real(),
  },
  (t) => [index().on(t.checkId, t.at), index().on(t.at)],
);

export type ServiceCheck = typeof serviceChecks.$inferSelect;

/**
 * TLS certificates found by the daily scan: the configured ports (443, 636, 3389) on every device that
 * is up, and the site behind each HTTPS service check. Warnings are logged at 30, 14 and 7 days left
 * and when one expires; self-signed certificates are listed but never warned about.
 */
export const certificates = pgTable(
  "certificates",
  {
    id: serial().primaryKey(),
    deviceId: integer().references(() => devices.id, { onDelete: "cascade" }),
    /** What was connected to: a device's IP, or an HTTPS service check's host name. */
    host: text().notNull(),
    port: integer().notNull(),
    /** Common name, or the first alternative name when there is none. */
    subject: text().notNull().default(""),
    /** Subject alternative names: DNS names and IP addresses. */
    names: text().array().notNull().default(sql`'{}'::text[]`),
    issuer: text().notNull().default(""),
    selfSigned: boolean().notNull().default(false),
    /** Host-name targets only: whether the certificate covers that name. */
    nameOk: boolean(),
    validFrom: timestamp(tz),
    validTo: timestamp(tz).notNull(),
    fingerprint: text().notNull(),
    /** The last warning logged (30, 14 or 7 days left; 0 once expired), so each is logged once. */
    warnedDays: integer(),
    firstSeenAt: timestamp(tz).notNull().defaultNow(),
    lastSeenAt: timestamp(tz).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.host, t.port), index().on(t.deviceId), index().on(t.validTo)],
);

export type Certificate = typeof certificates.$inferSelect;

/**
 * Which MAC answered for which IP, according to which source: a router's or firewall's ARP table
 * ("arp:<device id>"), the monitor's own ARP table ("local"), UniFi ("unifi") or NetBIOS ("netbios").
 * One row per pairing per source, so it is small; it answers "who had 10.0.0.50 last week" and
 * "where has this laptop been". Kept a year.
 */
export const addressHistory = pgTable(
  "address_history",
  {
    ip: text().notNull(),
    mac: text().notNull(),
    source: text().notNull(),
    firstSeenAt: timestamp(tz).notNull().defaultNow(),
    lastSeenAt: timestamp(tz).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.ip, t.mac, t.source), index().on(t.mac), index().on(t.lastSeenAt)],
);

/**
 * IP address conflicts: one source saw the address answer from one MAC, then another, then the first
 * again within an hour. Open while resolvedAt is null; resolved after an hour with one MAC only.
 */
export const ipConflicts = pgTable(
  "ip_conflicts",
  {
    id: serial().primaryKey(),
    ip: text().notNull(),
    macs: text().array().notNull(),
    source: text().notNull(),
    detectedAt: timestamp(tz).notNull().defaultNow(),
    lastSeenAt: timestamp(tz).notNull().defaultNow(),
    resolvedAt: timestamp(tz),
  },
  (t) => [index().on(t.ip), index().on(t.resolvedAt)],
);

export type AddressSighting = typeof addressHistory.$inferSelect;
export type IpConflict = typeof ipConflicts.$inferSelect;

export type InternetTarget = typeof internetTargets.$inferSelect;
export type InternetOutage = typeof internetOutages.$inferSelect;

export type Device = typeof devices.$inferSelect;
export type HiddenMac = typeof hiddenMacs.$inferSelect;
export type DeviceSsh = typeof deviceSsh.$inferSelect;
export type ConfigBackup = typeof configBackups.$inferSelect;
export type Subnet = typeof subnets.$inferSelect;
export type SnmpProfile = typeof snmpProfiles.$inferSelect;
export type Interface = typeof interfaces.$inferSelect;
export type Event = typeof events.$inferSelect;
export type Job = typeof jobs.$inferSelect;
export type DeviceMetric = typeof deviceMetrics.$inferSelect;
export type VirtualMachine = typeof virtualMachines.$inferSelect;

/**
 * When a device or a service check was down, for uptime reports: one row per outage, open while
 * endedAt is null. Kept for 400 days, long after the samples are pruned. Exactly one of deviceId and
 * checkId is set. Written by reconciling with the current status after each round of checks.
 */
export const outages = pgTable(
  "outages",
  {
    id: serial().primaryKey(),
    deviceId: integer().references(() => devices.id, { onDelete: "cascade" }),
    checkId: integer().references(() => serviceChecks.id, { onDelete: "cascade" }),
    startedAt: timestamp(tz).notNull(),
    endedAt: timestamp(tz),
  },
  (t) => [index().on(t.deviceId, t.startedAt), index().on(t.checkId, t.startedAt), index().on(t.startedAt)],
);

/**
 * Syslog messages and SNMP traps sent to the monitor. `severity` is the syslog level (0 emergency …
 * 7 debug); traps get one from what they mean (a restart is 2, critical). The device is matched by
 * the sender's address; null when it isn't a known device. Kept LOG_KEEP_DAYS.
 */
export const logMessages = pgTable(
  "log_messages",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    at: timestamp(tz).notNull().defaultNow(),
    deviceId: integer().references(() => devices.id, { onDelete: "set null" }),
    source: text().notNull(),
    kind: text().$type<"syslog" | "trap">().notNull(),
    severity: smallint().notNull(),
    facility: smallint(),
    /** The host name in the message, when it has one. */
    host: text(),
    /** Syslog: the program or tag ("sshd", "%LINK-3-UPDOWN"). Traps: the trap's name or OID. */
    app: text(),
    message: text().notNull(),
  },
  (t) => [index().on(t.at), index().on(t.deviceId, t.at), index().on(t.source, t.at)],
);

/**
 * Read-only API tokens, for Prometheus (/api/metrics) and scripts (/api/v1/…). Only a SHA-256 hash of
 * the token is stored; the token itself is shown once, when it's made.
 */
export const apiTokens = pgTable("api_tokens", {
  id: serial().primaryKey(),
  name: text().notNull(),
  tokenHash: text().notNull().unique(),
  /** The first characters, so a person can tell tokens apart. */
  prefix: text().notNull(),
  createdBy: text().notNull().default(""),
  createdAt: timestamp(tz).notNull().defaultNow(),
  lastUsedAt: timestamp(tz),
  lastUsedFrom: text(),
});

/**
 * Packet captures. The capture container records each enabled one with dumpcap; the files live in
 * the "captures" volume (c<id>/), not here. Deleting a row deletes its files.
 */
export const captures = pgTable("captures", {
  id: serial().primaryKey(),
  name: text().notNull(),
  /** A network interface on the server ("eth0"), or "any". */
  iface: text().notNull(),
  /** Capture filter (BPF, as in tcpdump): only matching packets are recorded. Empty = all. */
  filter: text().notNull().default(""),
  /** Bytes kept of each packet; 0 = whole packets. */
  snaplen: integer().notNull().default(512),
  enabled: boolean().notNull().default(true),
  createdBy: text().notNull().default(""),
  createdAt: timestamp(tz).notNull().defaultNow(),
});
