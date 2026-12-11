/** Background job names, labels and how often they run. Shared by the scheduler and the portal. */
import { config } from "./config";

/** Set by deploy/compose.yaml when the host updater is installed. */
const updaterMounted = () => Boolean(process.env.NM_STATE_DIR);

export const JOB_NAMES = ["ping", "internet", "scan", "identify", "oui", "snmp-discover", "snmp-poll", "snmp-tables", "unifi", "ad", "config-backup", "updates", "prune"] as const;
export type JobName = (typeof JOB_NAMES)[number];

export type JobDef = { name: JobName; label: string; description: string; intervalMs: () => number; enabled: () => boolean; disabledReason?: string };

export const jobDefs: Record<JobName, JobDef> = {
  ping: {
    name: "ping",
    label: "Ping checks",
    description: "Pings every monitored device (TCP fallback for hosts that drop ICMP).",
    intervalMs: () => config.pingIntervalSec * 1000,
    enabled: () => true,
  },
  internet: {
    name: "internet",
    label: "Internet checks",
    description: "Every 30 seconds, pings the firewall and services on the internet to tell an ISP outage from a local network problem.",
    intervalMs: () => 30_000,
    enabled: () => true,
  },
  scan: {
    name: "scan",
    label: "Subnet sweeps",
    description: "Sweeps each subnet on its own interval to find new devices.",
    // Checks every 30s which subnets are due; each subnet has its own interval.
    intervalMs: () => 30_000,
    enabled: () => true,
  },
  identify: {
    name: "identify",
    label: "Device identification",
    description: "Finds MAC addresses (ARP, NetBIOS), looks up the vendor and guesses the device type.",
    intervalMs: () => 30 * 60_000,
    enabled: () => true,
  },
  oui: {
    name: "oui",
    label: "Vendor list update",
    description: "Downloads the IEEE MAC vendor registry (standards-oui.ieee.org) once a week.",
    intervalMs: () => 7 * 24 * 60 * 60_000,
    enabled: () => config.ouiAutoUpdate,
    disabledReason: "Turned off in Settings → Network and DNS. The built-in list of common vendors is used instead.",
  },
  "snmp-discover": {
    name: "snmp-discover",
    label: "SNMP discovery",
    description: "Tries your SNMP profiles on devices that don't have one yet (each device at most once a day).",
    intervalMs: () => 15 * 60_000,
    enabled: () => true,
  },
  "snmp-poll": {
    name: "snmp-poll",
    label: "SNMP polling",
    description: "System info, uptime and interface traffic from SNMP devices.",
    intervalMs: () => config.snmpIntervalMin * 60_000,
    enabled: () => true,
  },
  "snmp-tables": {
    name: "snmp-tables",
    label: "Switch port mapping",
    description: "Reads MAC tables from switches and ARP tables from routers/firewalls to place devices on ports.",
    intervalMs: () => config.fdbIntervalMin * 60_000,
    enabled: () => true,
  },
  unifi: {
    name: "unifi",
    label: "UniFi sync",
    description: "Imports APs, switches and gateways from the UniFi controller and matches clients to devices.",
    intervalMs: () => config.unifi.intervalMin * 60_000,
    enabled: () => config.unifi.configured,
    disabledReason: "Add the controller address and a local admin login in Settings → UniFi.",
  },
  ad: {
    name: "ad",
    label: "Active Directory sync",
    description: "Imports enabled computer accounts and resolves them in DNS.",
    intervalMs: () => config.ad.intervalMin * 60_000,
    enabled: () => config.ad.configured,
    disabledReason: "Add the server URL, bind user, password and search base in Settings → Active Directory.",
  },
  "config-backup": {
    name: "config-backup",
    label: "Configuration backups",
    description: "Logs in over SSH to devices with backups turned on and saves their configuration when it changed.",
    intervalMs: () => 24 * 60 * 60_000,
    enabled: () => true,
  },
  updates: {
    name: "updates",
    label: "Updates",
    description: "Looks for new versions reported by the updater on the server, and installs them at the chosen hour if automatic updates are on.",
    intervalMs: () => 5 * 60_000,
    enabled: updaterMounted,
    disabledReason: "Needs the updater on the server, which deploy/install.sh sets up.",
  },
  prune: {
    name: "prune",
    label: "Housekeeping",
    description: "Deletes old samples and events, and stale devices if auto-delete is on.",
    intervalMs: () => 6 * 60 * 60_000,
    enabled: () => true,
  },
};
