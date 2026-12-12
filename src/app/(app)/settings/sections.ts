/** The Settings sections, in sidebar order. Pure data: imported by the client sidebar too. */

export type SectionKey = "overview" | "ad" | "unifi" | "snmp" | "hyperv" | "network" | "monitoring" | "devices" | "notifications" | "logs" | "capture" | "jobs" | "account" | "https" | "api" | "updates";

export type NavEntry = { key: SectionKey; href: string; label: string; blurb: string };

export const SETTINGS_NAV: { group: string; items: NavEntry[] }[] = [
  {
    group: "",
    items: [{ key: "overview", href: "/settings", label: "Overview", blurb: "Everything at a glance." }],
  },
  {
    group: "Connections",
    items: [
      { key: "ad", href: "/settings/active-directory", label: "Active Directory", blurb: "Import domain computers and let domain users sign in." },
      { key: "unifi", href: "/settings/unifi", label: "UniFi", blurb: "APs, switches, and which AP or switch port each client is on." },
      { key: "snmp", href: "/settings/snmp", label: "SNMP", blurb: "Credentials for switches, the firewall and servers." },
      { key: "hyperv", href: "/settings/hyperv", label: "Hyper-V hosts", blurb: "Setup script and guide for listing virtual machines over SSH." },
    ],
  },
  {
    group: "Monitoring",
    items: [
      { key: "network", href: "/settings/network", label: "Network and DNS", blurb: "DNS servers for names, and fallback ports for hosts that drop ping." },
      { key: "devices", href: "/settings/devices", label: "Monitored devices", blurb: "Which device types are monitored, devices hidden by MAC address, and devices set to be monitored anyway." },
      { key: "monitoring", href: "/settings/monitoring", label: "Checks and history", blurb: "How often devices are checked, when they count as down, and how long history is kept." },
      { key: "notifications", href: "/settings/notifications", label: "Notifications", blurb: "Email and webhooks (Teams, Slack, Discord, ntfy) when devices go down or have problems." },
      { key: "logs", href: "/settings/logs", label: "Syslog and traps", blurb: "Receive logs and SNMP traps from devices, and which ones become events." },
      { key: "capture", href: "/settings/capture", label: "Packet capture", blurb: "How many days and how much disk the packet captures keep." },
      { key: "jobs", href: "/settings/jobs", label: "Background jobs", blurb: "What ran, when, and whether it worked. Run any job now." },
    ],
  },
  {
    group: "System",
    items: [
      { key: "account", href: "/settings/account", label: "Admin account", blurb: "Change the local admin password." },
      { key: "https", href: "/settings/https", label: "HTTPS certificate", blurb: "The certificate browsers see: self-signed, or one from your certificate authority." },
      { key: "api", href: "/settings/api", label: "API and metrics", blurb: "Tokens for Prometheus and scripts: metrics, devices, events and uptime." },
      { key: "updates", href: "/settings/updates", label: "Updates", blurb: "Which version is installed, and installing new ones automatically." },
    ],
  },
];

export type StatusTone = "ok" | "bad" | "off" | "info";
export type SectionStatus = { tone: StatusTone; label: string; summary?: string };
