/** The Settings sections, in sidebar order. Pure data: imported by the client sidebar too. */

export type SectionKey = "overview" | "ad" | "unifi" | "snmp" | "network" | "monitoring" | "jobs";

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
    ],
  },
  {
    group: "Monitoring",
    items: [
      { key: "network", href: "/settings/network", label: "Network and DNS", blurb: "DNS servers for names, and fallback ports for hosts that drop ping." },
      { key: "monitoring", href: "/settings/monitoring", label: "Checks and history", blurb: "How often devices are checked, when they count as down, and how long history is kept." },
      { key: "jobs", href: "/settings/jobs", label: "Background jobs", blurb: "What ran, when, and whether it worked. Run any job now." },
    ],
  },
];

export type StatusTone = "ok" | "bad" | "off" | "info";
export type SectionStatus = { tone: StatusTone; label: string; summary?: string };
