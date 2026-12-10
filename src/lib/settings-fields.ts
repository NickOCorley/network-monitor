/**
 * Every setting the portal can edit. The key is also the environment variable that seeds it, so an
 * existing .env keeps working; a value saved in the portal wins. Pure data: safe to import anywhere.
 */

export type SettingType = "text" | "number" | "bool" | "secret";
export type SettingSection = "network" | "monitoring" | "ad" | "unifi";

export type SettingField = {
  key: string;
  section: SettingSection;
  label: string;
  type: SettingType;
  default: string;
  hint?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  /** Narrow fields share a row with others. */
  wide?: boolean;
};

export const SECTIONS: Record<SettingSection, { title: string; intro: string }> = {
  network: {
    title: "Network and DNS",
    intro: "Which DNS servers to ask for names, and which ports prove a host is alive when it drops ping.",
  },
  monitoring: {
    title: "Monitoring",
    intro: "How often devices are checked and how long history is kept.",
  },
  ad: {
    title: "Active Directory",
    intro: "Imports computer accounts and, optionally, lets domain users sign in. A plain read-only domain account is enough to bind.",
  },
  unifi: {
    title: "UniFi",
    intro: "Imports APs, switches and gateways from the controller, and matches its clients to known devices. Use an API key, or a local read-only admin.",
  },
};

export const SETTING_FIELDS: SettingField[] = [
  // Network
  { key: "DNS_SERVERS", section: "network", label: "DNS servers", type: "text", default: "", placeholder: "10.0.0.10, 10.0.0.11", hint: "Your domain controllers, comma separated. Empty = the container's resolver.", wide: true },
  { key: "TCP_PROBE_PORTS", section: "network", label: "TCP fallback ports", type: "text", default: "445,3389,22,443,80", hint: "Tried when a host ignores ping. A refused connection still counts as up. Empty = ping only.", wide: true },
  { key: "SCAN_CONCURRENCY", section: "network", label: "Parallel probes", type: "number", default: "64", min: 4, max: 512, hint: "How many addresses are probed at once." },

  // Monitoring
  { key: "PING_INTERVAL_SEC", section: "monitoring", label: "Check every (seconds)", type: "number", default: "60", min: 15, max: 3600 },
  { key: "DOWN_AFTER_FAILS", section: "monitoring", label: "Down after missed checks", type: "number", default: "2", min: 1, max: 20 },
  { key: "SNMP_INTERVAL_MIN", section: "monitoring", label: "SNMP poll every (minutes)", type: "number", default: "5", min: 1, max: 1440 },
  { key: "FDB_INTERVAL_MIN", section: "monitoring", label: "Switch port mapping every (minutes)", type: "number", default: "15", min: 5, max: 1440 },
  { key: "RETENTION_DAYS", section: "monitoring", label: "Keep history (days)", type: "number", default: "14", min: 1, max: 365 },
  { key: "AUTO_REMOVE_DAYS", section: "monitoring", label: "Auto-delete devices unseen for (days)", type: "number", default: "0", min: 0, max: 3650, hint: "0 = never. Devices added by hand are kept." },

  // Active Directory
  { key: "AD_URL", section: "ad", label: "Server URL", type: "text", default: "", placeholder: "ldaps://dc01.corp.example.com:636", hint: "ldaps:// (636) where possible, or ldap:// (389).", wide: true },
  { key: "AD_BIND_USER", section: "ad", label: "Bind user", type: "text", default: "", placeholder: "svc-netmon@corp.example.com" },
  { key: "AD_BIND_PASSWORD", section: "ad", label: "Bind password", type: "secret", default: "" },
  { key: "AD_BASE_DN", section: "ad", label: "Search base", type: "text", default: "", placeholder: "DC=corp,DC=example,DC=com", wide: true },
  { key: "AD_COMPUTER_FILTER", section: "ad", label: "Computer filter", type: "text", default: "(operatingSystem=*Server*)", hint: "LDAP filter added to “enabled computer accounts”. (objectClass=computer) imports workstations too.", wide: true },
  { key: "AD_STALE_DAYS", section: "ad", label: "Skip accounts idle for (days)", type: "number", default: "90", min: 1, max: 3650 },
  { key: "AD_INTERVAL_MIN", section: "ad", label: "Sync every (minutes)", type: "number", default: "60", min: 5, max: 1440 },
  { key: "AD_VERIFY_TLS", section: "ad", label: "Verify the DC's TLS certificate (only if the VM trusts your internal CA)", type: "bool", default: "false" },
  { key: "AD_LOGIN", section: "ad", label: "Let domain users sign in to the portal", type: "bool", default: "false" },
  { key: "AD_DOMAIN", section: "ad", label: "Sign-in domain", type: "text", default: "", placeholder: "corp.example.com", hint: "“jdoe” signs in as jdoe@this-domain." },
  { key: "AD_LOGIN_GROUP", section: "ad", label: "Allowed group (DN)", type: "text", default: "", placeholder: "CN=Network Monitor Users,OU=Groups,DC=corp,DC=example,DC=com", hint: "Nested membership counts. Empty = any enabled domain user.", wide: true },

  // UniFi
  { key: "UNIFI_URL", section: "unifi", label: "Controller URL", type: "text", default: "", placeholder: "https://10.0.0.1", hint: "UniFi OS console: https://<ip>. Self-hosted controller: https://<ip>:8443.", wide: true },
  { key: "UNIFI_API_KEY", section: "unifi", label: "API key", type: "secret", default: "", hint: "UniFi OS: Network → Settings → Control Plane → Integrations.", wide: true },
  { key: "UNIFI_USERNAME", section: "unifi", label: "Or: local admin user", type: "text", default: "", hint: "Used when there's no API key. Adds switch-port locations for wired clients." },
  { key: "UNIFI_PASSWORD", section: "unifi", label: "Local admin password", type: "secret", default: "" },
  { key: "UNIFI_SITE", section: "unifi", label: "Site", type: "text", default: "default" },
  { key: "UNIFI_INTERVAL_MIN", section: "unifi", label: "Sync every (minutes)", type: "number", default: "10", min: 1, max: 1440 },
  { key: "UNIFI_VERIFY_TLS", section: "unifi", label: "Verify the controller's TLS certificate (off for self-signed)", type: "bool", default: "false" },
];

export const FIELD_BY_KEY = new Map(SETTING_FIELDS.map((f) => [f.key, f]));
export const SECRET_KEYS = new Set(SETTING_FIELDS.filter((f) => f.type === "secret").map((f) => f.key));
