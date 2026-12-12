/**
 * Every setting the portal can edit. The key is also the environment variable that seeds it, so an
 * existing .env keeps working; a value saved in the portal wins. Pure data: safe to import anywhere.
 */

export type SettingType = "text" | "number" | "bool" | "secret" | "choice";
export type SettingSection = "network" | "monitoring" | "devices" | "logs" | "capture" | "ad" | "unifi" | "updates" | "notify" | "links";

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
  /** type "number": allow decimals (0.1), not just whole numbers. */
  decimals?: boolean;
  /** Narrow fields share a row with others. */
  wide?: boolean;
  /** type "choice": the allowed values, shown as selectable cards. */
  options?: { value: string; label: string; hint?: string }[];
  /** Only shown while another field in the same section has one of these values (still submitted, so nothing is lost). */
  showWhen?: { key: string; values: string[] };
  /** Overrides `hint` while another field has a given value: { key, hints: { value: hint } }. */
  hintWhen?: { key: string; hints: Record<string, string> };
  /**
   * type "text": common values offered as cards, plus "Custom" for typing your own. The value saved
   * is still the text; a saved value that matches a preset (or one of its `aliases`) shows as it.
   */
  presets?: { value: string; label: string; hint?: string; aliases?: string[] }[];
  /** type "text" with presets: a "how to write one" panel shown under the custom box. */
  guide?: FieldGuide;
  /** A subheading the field is listed under, in the order the groups first appear. */
  group?: string;
  /** Rarely changed: listed under "More options", closed until opened. */
  advanced?: boolean;
};

/** Help for writing a custom value: short rules, then examples that can be copied into the box. */
export type FieldGuide = {
  title: string;
  intro: string;
  rules: { code: string; meaning: string }[];
  examples: { code: string; meaning: string }[];
  notes?: string[];
};

const COMPUTER_FILTER_GUIDE: FieldGuide = {
  title: "How to write a custom filter",
  intro:
    "The search always looks for enabled computer accounts. Your filter narrows that down: an account is imported only if it also matches the filter. Filters use LDAP syntax, and every condition sits in its own parentheses.",
  rules: [
    { code: "(attribute=value)", meaning: "The attribute has this value. Not case sensitive." },
    { code: "*", meaning: "Wildcard: (name=SQL*) starts with SQL, (operatingSystem=*Server*) contains Server." },
    { code: "(&(…)(…))", meaning: "AND: every condition inside must match." },
    { code: "(|(…)(…))", meaning: "OR: any one is enough. Use it to import several kinds of computer at once." },
    { code: "(!(…))", meaning: "NOT: leaves out what matches." },
  ],
  examples: [
    { code: "(operatingSystem=Windows Server 2022*)", meaning: "Only Windows Server 2022." },
    { code: "(|(operatingSystem=*Server*)(operatingSystem=*Linux*))", meaning: "Windows servers and domain-joined Linux machines." },
    { code: "(|(operatingSystem=*Server*)(name=KIOSK-*))", meaning: "Servers, plus workstations named KIOSK-…" },
    { code: "(&(operatingSystem=*Server*)(!(name=*-TEST*)))", meaning: "Servers, except those with -TEST in the name." },
    {
      code: "(|(operatingSystem=*Server*)(memberOf=CN=Monitored PCs,OU=Groups,DC=corp,DC=example,DC=com))",
      meaning: "Servers, plus the computers in one group. Put your group's DN in its place.",
    },
    { code: "(description=*monitor*)", meaning: "Computers whose description contains “monitor”." },
  ],
  notes: [
    "Useful attributes: name, operatingSystem, operatingSystemVersion, description, dNSHostName, location, memberOf.",
    "To import from one OU only, set the Search base to that OU: a filter can't match on OU.",
    "memberOf= only sees direct members of the group. For nested groups write memberOf:1.2.840.113556.1.4.1941:= instead.",
    "Only computer accounts are imported. Users, groups and contacts aren't devices, so they never match.",
    "Save and test connection shows how many accounts the filter matches, before the sync imports them.",
  ],
};

export const SECTIONS: Record<SettingSection, { title: string; intro: string }> = {
  network: {
    title: "Network and DNS",
    intro: "Which DNS servers to ask for names, which ports prove a host is alive when it drops ping, and how devices are identified.",
  },
  monitoring: {
    title: "Checks and history",
    intro: "How often devices are checked, how long history is kept, and the time zone for times shown in the portal.",
  },
  devices: {
    title: "Device types to monitor",
    intro: "Devices of the types left unticked aren't checked and are hidden from the lists. Subnet sweeps, MAC lookups and SNMP discovery still run on every device, so a device that turns out to be one of the ticked types (a switch that only says so over SNMP) starts being monitored by itself.",
  },
  logs: {
    title: "Syslog and traps",
    intro: "Devices can send their logs (syslog, UDP 514) and SNMP traps (UDP 162) to this server. They're listed on the Logs page and on each device's page; serious ones become events, which notifications can send.",
  },
  capture: {
    title: "Packet capture",
    intro: "How much the captures on the Captures page keep. Files are deleted oldest first when they are older than the days below, or when all captures together pass the storage limit.",
  },
  ad: {
    title: "Active Directory",
    intro: "Imports computer accounts and, optionally, lets domain users sign in. A plain read-only domain account is enough to bind.",
  },
  updates: {
    title: "Automatic updates",
    intro: "New versions are installed by the updater on the server. It backs up the database first, and puts the previous version back if the new one doesn't start.",
  },
  notify: {
    title: "Email server",
    intro: "The mail server email notifications are sent through: your Exchange server, a Microsoft 365 SMTP relay connector, or any relay that accepts mail from this server. Webhooks don't need it.",
  },
  links: {
    title: "Links in notifications",
    intro: "Email and webhook messages link each event to its device in the portal.",
  },
  unifi: {
    title: "UniFi",
    intro: "Imports APs, switches and gateways from the controller, and records which AP or switch port each client is connected to.",
  },
};

export const SETTING_FIELDS: SettingField[] = [
  // Updates
  { key: "UPDATE_AUTO", section: "updates", label: "Install new versions automatically", type: "bool", default: "true" },
  { key: "UPDATE_HOUR", section: "updates", label: "Install at (hour, 0–23)", type: "number", default: "3", min: 0, max: 23, hint: "In the portal's time zone (Checks and history). Automatic installs wait for this hour, so the restart doesn't interrupt the working day." },

  // Network
  { key: "DNS_SERVERS", section: "network", label: "DNS servers", type: "text", default: "", placeholder: "10.0.0.10, 10.0.0.11", hint: "Your domain controllers, comma separated. Empty = the container's resolver.", wide: true },
  { key: "TCP_PROBE_PORTS", section: "network", label: "TCP fallback ports", type: "text", default: "445,3389,22,443,80", hint: "Tried when a host ignores ping. A refused connection still counts as up. Empty = ping only.", wide: true },
  { key: "SCAN_CONCURRENCY", section: "network", label: "Parallel probes", type: "number", default: "64", min: 4, max: 512, hint: "How many addresses are probed at once.", advanced: true },
  { key: "NETBIOS_LOOKUP", section: "network", label: "Ask hosts for their name and MAC address over NetBIOS (UDP 137). Identifies Windows machines and Hyper-V VMs on any subnet.", type: "bool", default: "true" },
  { key: "OUI_AUTO_UPDATE", section: "network", label: "Download the IEEE vendor list weekly (needs internet access to standards-oui.ieee.org)", type: "bool", default: "true" },

  // Monitoring
  { key: "PING_INTERVAL_SEC", section: "monitoring", label: "Check every (seconds)", type: "number", default: "60", min: 15, max: 3600, group: "Device checks" },
  { key: "DOWN_AFTER_FAILS", section: "monitoring", label: "Down after missed checks", type: "number", default: "2", min: 1, max: 20, group: "Device checks" },
  { key: "SNMP_INTERVAL_MIN", section: "monitoring", label: "SNMP poll every (minutes)", type: "number", default: "5", min: 1, max: 1440, group: "Device checks" },
  { key: "FDB_INTERVAL_MIN", section: "monitoring", label: "Switch port mapping every (minutes)", type: "number", default: "15", min: 5, max: 1440, group: "Device checks" },
  { key: "IF_UTIL_PCT", section: "monitoring", label: "Port busy alert at (% of link speed)", type: "number", default: "80", min: 0, max: 100, hint: "Watched ports only (ones with a description, LAGs, or turned on by hand). 0 = off.", group: "Port alerts" },
  { key: "IF_UTIL_MIN", section: "monitoring", label: "…for at least (minutes)", type: "number", default: "10", min: 0, max: 1440, hint: "Checked at each SNMP poll, so this rounds up to the poll interval.", group: "Port alerts" },
  { key: "IF_ERROR_PCT", section: "monitoring", label: "Port errors alert at (% of packets)", type: "number", default: "0.1", min: 0, max: 100, decimals: true, hint: "CRC and other receive or send errors. At least 10 errors between two polls. 0 = off.", group: "Port alerts" },
  { key: "IF_DISCARD_PCT", section: "monitoring", label: "Port discards alert at (% of packets)", type: "number", default: "1", min: 0, max: 100, decimals: true, hint: "Packets dropped, usually because the port is congested. 0 = off.", group: "Port alerts" },
  { key: "CONFIG_BACKUP_HOURS", section: "monitoring", label: "Configuration backups every (hours)", type: "number", default: "24", min: 1, max: 168, hint: "A configuration change is noticed at the next backup. Hourly catches changes the same hour.", group: "Device checks" },
  { key: "TLS_SCAN_PORTS", section: "monitoring", label: "Certificate scan ports", type: "text", default: "443, 636, 3389", hint: "Read once a day on every monitored device that's up, to warn 30, 14 and 7 days before a certificate expires. Empty = off. HTTPS service checks are always read.", wide: true, group: "Device checks" },
  // Monitored devices (its own form: src/app/(app)/settings/devices)
  { key: "MONITOR_SKIP_KINDS", section: "devices", label: "Device types not monitored", type: "text", default: "", hint: "Comma separated device types. Empty = every type is monitored." },

  { key: "LOG_RECEIVER", section: "logs", label: "Receive syslog and traps", type: "bool", default: "true", hint: "Listens on UDP 514 (syslog) and UDP 162 (SNMP v1 and v2c traps)." },
  { key: "TRAP_COMMUNITY", section: "logs", label: "Trap community", type: "secret", default: "", hint: "Only accept traps sent with this community. Empty = any.", showWhen: { key: "LOG_RECEIVER", values: ["true"] } },
  {
    key: "LOG_EVENT_LEVEL",
    section: "logs",
    label: "Make an event for",
    type: "choice",
    default: "2",
    showWhen: { key: "LOG_RECEIVER", values: ["true"] },
    options: [
      { value: "off", label: "Nothing", hint: "Keep them on the Logs page only." },
      { value: "2", label: "Critical and worse", hint: "Syslog levels 0–2, and restart traps." },
      { value: "3", label: "Errors and worse", hint: "Adds level 3: link down messages, failed logins on some devices. Busier." },
      { value: "4", label: "Warnings and worse", hint: "Adds level 4 and every trap that isn't a link change." },
    ],
  },
  { key: "LOG_KEEP_DAYS", section: "logs", label: "Keep messages (days)", type: "number", default: "14", min: 1, max: 365, showWhen: { key: "LOG_RECEIVER", values: ["true"] } },
  {
    key: "CAPTURE_KEEP_DAYS",
    section: "capture",
    label: "Keep captures (days)",
    type: "number",
    default: "14",
    min: 1,
    max: 90,
    hint: "The most that is kept. The storage limit below usually decides first on a busy link: the oldest files go first.",
  },
  {
    key: "CAPTURE_MAX_GB",
    section: "capture",
    label: "Storage limit (GB)",
    type: "number",
    default: "50",
    min: 1,
    max: 10000,
    hint: "For all captures together. Whatever the limit, at least 10% of the disk is always left free.",
  },
  { key: "TIME_ZONE", section: "monitoring", label: "Time zone", type: "text", default: "", placeholder: "America/New_York", hint: "For times shown in the portal and the hour automatic updates run. Empty = the server's time zone. Names like America/Chicago, Europe/London or UTC.", wide: true, group: "History and time" },
  { key: "RETENTION_DAYS", section: "monitoring", label: "Keep history (days)", type: "number", default: "14", min: 1, max: 365, group: "History and time" },
  { key: "AUTO_REMOVE_DAYS", section: "monitoring", label: "Auto-delete devices unseen for (days)", type: "number", default: "0", min: 0, max: 3650, hint: "0 = never. Devices added by hand are kept.", group: "History and time" },

  // Active Directory
  { key: "AD_URL", section: "ad", label: "Server URL", type: "text", default: "", placeholder: "ldaps://dc01.corp.example.com:636", hint: "Use ldaps://<dc>:636. Most DCs refuse password binds over plain ldap:// (389) because they require LDAP signing.", wide: true },
  { key: "AD_BIND_USER", section: "ad", label: "Bind user", type: "text", default: "", placeholder: "svc-netmon@corp.example.com", hint: "user@domain, DOMAIN\\user, or just the account name (the domain is added)." },
  { key: "AD_BIND_PASSWORD", section: "ad", label: "Bind password", type: "secret", default: "" },
  { key: "AD_BASE_DN", section: "ad", label: "Search base", type: "text", default: "", placeholder: "DC=corp,DC=example,DC=com", wide: true },
  {
    key: "AD_COMPUTER_FILTER",
    section: "ad",
    label: "Computers to import",
    type: "text",
    default: "(operatingSystem=*Server*)",
    hint: "An LDAP filter. Only enabled computer accounts that match it are imported.",
    wide: true,
    presets: [
      { value: "(operatingSystem=*Server*)", label: "Servers", hint: "Windows Server, any version." },
      { value: "(&(operatingSystem=Windows*)(!(operatingSystem=*Server*)))", label: "Workstations", hint: "Windows desktops and laptops, no servers." },
      { value: "(objectCategory=computer)", label: "All computers", hint: "Every enabled computer account.", aliases: ["(objectClass=computer)"] },
    ],
    guide: COMPUTER_FILTER_GUIDE,
    advanced: true,
  },
  { key: "AD_STALE_DAYS", section: "ad", label: "Skip accounts idle for (days)", type: "number", default: "90", min: 1, max: 3650, advanced: true },
  { key: "AD_INTERVAL_MIN", section: "ad", label: "Sync every (minutes)", type: "number", default: "60", min: 5, max: 1440, advanced: true },
  { key: "AD_VERIFY_TLS", section: "ad", label: "Verify the DC's TLS certificate (only if the VM trusts your internal CA)", type: "bool", default: "false", advanced: true },
  { key: "AD_LOGIN", section: "ad", label: "Let domain users sign in to the portal", type: "bool", default: "false" },
  { key: "AD_DOMAIN", section: "ad", label: "Sign-in domain", type: "text", default: "", placeholder: "corp.example.com", hint: "“jdoe” signs in as jdoe@this-domain." },
  { key: "AD_LOGIN_GROUP", section: "ad", label: "Allowed group (DN)", type: "text", default: "", placeholder: "CN=Slice Network Monitor Users,OU=Groups,DC=corp,DC=example,DC=com", hint: "Nested membership counts. Empty = any enabled domain user.", wide: true },

  // UniFi
  {
    key: "UNIFI_CONTROLLER",
    section: "unifi",
    label: "What runs your UniFi controller?",
    type: "choice",
    default: "auto",
    wide: true,
    options: [
      { value: "classic", label: "Self-hosted Network Application", hint: "The UniFi Controller software installed on Windows, Linux or Docker." },
      { value: "unifi-os", label: "UniFi OS console", hint: "Dream Machine, Cloud Gateway, Cloud Key Gen2+ or UniFi OS Server." },
      { value: "auto", label: "Not sure", hint: "Detect it from the controller's address." },
    ],
  },
  {
    key: "UNIFI_URL",
    section: "unifi",
    label: "Controller address",
    type: "text",
    default: "",
    placeholder: "https://10.0.0.5:8443",
    hint: "Self-hosted: https://<server>:8443. UniFi OS: https://<console IP>.",
    hintWhen: { key: "UNIFI_CONTROLLER", hints: { classic: "The address you open the controller at, usually https://<server>:8443.", "unifi-os": "The console's address, like https://10.0.0.1 (no port)." } },
    wide: true,
  },
  {
    key: "UNIFI_USERNAME",
    section: "unifi",
    label: "Local admin username",
    type: "text",
    default: "",
    hint: "A local account, not a UI.com cloud login, and without two-factor. The View Only role is enough.",
  },
  { key: "UNIFI_PASSWORD", section: "unifi", label: "Password", type: "secret", default: "" },
  {
    key: "UNIFI_API_KEY",
    section: "unifi",
    label: "Or: API key",
    type: "secret",
    default: "",
    hint: "UniFi OS only (Network 9+): Settings → Control Plane → Integrations. Gives less detail than a login: no switch-port locations.",
    showWhen: { key: "UNIFI_CONTROLLER", values: ["unifi-os", "auto"] },
    wide: true,
  },
  { key: "UNIFI_SITE", section: "unifi", label: "Site ID", type: "text", default: "default", hint: "From the controller's address bar: …/manage/site/default/… Not the display name." },
  { key: "UNIFI_INTERVAL_MIN", section: "unifi", label: "Sync every (minutes)", type: "number", default: "10", min: 1, max: 1440, advanced: true },
  { key: "UNIFI_VERIFY_TLS", section: "unifi", label: "Verify the controller's TLS certificate (leave off for the self-signed certificate it ships with)", type: "bool", default: "false", advanced: true },

  // Notifications
  {
    key: "SMTP_SECURITY",
    section: "notify",
    label: "Encryption",
    type: "choice",
    default: "auto",
    wide: true,
    options: [
      { value: "auto", label: "STARTTLS when offered", hint: "Port 25 or 587. Encrypts if the server supports it, as Exchange does." },
      { value: "tls", label: "TLS from the start", hint: "Port 465 (SMTPS)." },
      { value: "none", label: "None", hint: "Plain text, for a relay that only takes unencrypted mail." },
    ],
  },
  { key: "SMTP_HOST", section: "notify", label: "SMTP server", type: "text", default: "", placeholder: "mail.corp.example.com", hint: "Host name or IP address." },
  { key: "SMTP_PORT", section: "notify", label: "Port", type: "number", default: "25", min: 1, max: 65535 },
  { key: "SMTP_FROM", section: "notify", label: "From address", type: "text", default: "", placeholder: "Network Monitor <netmon@corp.example.com>", hint: "Most relays only accept a sender in your own domain.", wide: true },
  { key: "SMTP_USER", section: "notify", label: "Username", type: "text", default: "", hint: "Leave empty for a relay that accepts mail from this server's IP address." },
  { key: "SMTP_PASSWORD", section: "notify", label: "Password", type: "secret", default: "" },
  {
    key: "PORTAL_URL",
    section: "links",
    label: "Portal address, for links in notifications",
    type: "text",
    default: "",
    placeholder: "https://netmon.corp.example.com:8080",
    hint: "The address people open the portal at. Used by email and webhooks. Empty = notifications without links.",
    wide: true,
  },
  { key: "SMTP_VERIFY_TLS", section: "notify", label: "Verify the mail server's TLS certificate (only if this server trusts your internal CA)", type: "bool", default: "false", advanced: true },
];

export const FIELD_BY_KEY = new Map(SETTING_FIELDS.map((f) => [f.key, f]));
export const SECRET_KEYS = new Set(SETTING_FIELDS.filter((f) => f.type === "secret").map((f) => f.key));
