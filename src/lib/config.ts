/**
 * Runtime settings. Each one is looked up in this order: the value saved on the portal's Settings
 * page (src/lib/settings-store.ts), then the environment variable of the same name, then the default.
 * Only bootstrap values (the database and the session secret) come from outside the portal.
 */
import { portalValue } from "./settings-store";

const raw = (name: string): string | undefined => portalValue(name) ?? process.env[name];
const str = (name: string, fallback = ""): string => raw(name)?.trim() || fallback;
const num = (name: string, fallback: number): number => {
  const v = Number(raw(name));
  return Number.isFinite(v) && raw(name)?.trim() ? v : fallback;
};
const bool = (name: string, fallback: boolean): boolean => {
  const v = raw(name)?.trim().toLowerCase();
  if (!v) return fallback;
  return v === "1" || v === "true" || v === "yes" || v === "on";
};
const list = (name: string, fallback: string[] = []): string[] => {
  const v = str(name);
  return v ? v.split(/[,\s]+/).filter(Boolean) : fallback;
};

export const config = {
  /** Environment only: turning the poller off from the portal could lock you out of fixing it. */
  get pollerEnabled() {
    const v = process.env.POLLER_ENABLED?.trim().toLowerCase();
    return !(v === "0" || v === "false" || v === "no" || v === "off");
  },
  get dnsServers() {
    return list("DNS_SERVERS");
  },
  get pingIntervalSec() {
    return Math.max(15, num("PING_INTERVAL_SEC", 60));
  },
  get snmpIntervalMin() {
    return Math.max(1, num("SNMP_INTERVAL_MIN", 5));
  },
  get fdbIntervalMin() {
    return Math.max(5, num("FDB_INTERVAL_MIN", 15));
  },
  get downAfterFails() {
    return Math.max(1, num("DOWN_AFTER_FAILS", 2));
  },
  updates: {
    get auto() {
      return bool("UPDATE_AUTO", true);
    },
    get hour() {
      return Math.min(23, Math.max(0, Math.round(num("UPDATE_HOUR", 3))));
    },
  },
  get retentionDays() {
    return Math.max(1, num("RETENTION_DAYS", 14));
  },
  /** Delete devices not seen for this many days. 0 = never. */
  get autoRemoveDays() {
    return Math.max(0, num("AUTO_REMOVE_DAYS", 0));
  },
  /** TCP ports tried when a host ignores ping (Windows Firewall blocks ICMP by default). */
  get tcpProbePorts() {
    // Unlike other settings, an explicitly empty value means "no TCP fallback".
    const v = raw("TCP_PROBE_PORTS") ?? "445,3389,22,443,80";
    return v
      .split(/[,\s]+/)
      .filter(Boolean)
      .map(Number)
      .filter((p) => Number.isInteger(p) && p > 0 && p < 65536);
  },
  /** Ask hosts for their name and MAC over NetBIOS (UDP 137). */
  get netbiosLookup() {
    return bool("NETBIOS_LOOKUP", true);
  },
  /** Download the IEEE MAC vendor registry weekly. */
  get ouiAutoUpdate() {
    return bool("OUI_AUTO_UPDATE", true);
  },
  get scanConcurrency() {
    return Math.max(4, num("SCAN_CONCURRENCY", 64));
  },

  /** Where people open the portal (https://host:port), for links in notifications. Empty = no links. */
  get portalUrl() {
    return str("PORTAL_URL").replace(/\/+$/, "");
  },

  smtp: {
    get host() {
      return str("SMTP_HOST");
    },
    get port() {
      return Math.min(65535, Math.max(1, Math.round(num("SMTP_PORT", 25))));
    },
    /** "auto" (STARTTLS when offered), "tls" (implicit TLS, port 465) or "none". */
    get security(): "auto" | "tls" | "none" {
      const v = str("SMTP_SECURITY", "auto");
      return v === "tls" || v === "none" ? v : "auto";
    },
    get user() {
      return str("SMTP_USER");
    },
    get password() {
      return str("SMTP_PASSWORD");
    },
    get from() {
      return str("SMTP_FROM");
    },
    get verifyTls() {
      return bool("SMTP_VERIFY_TLS", false);
    },
    get configured() {
      return Boolean(this.host && this.from);
    },
  },

  unifi: {
    get url() {
      return str("UNIFI_URL").replace(/\/+$/, "");
    },
    /** "classic" (self-hosted Network Application), "unifi-os" (console) or "auto" (detect). */
    get controller(): "classic" | "unifi-os" | "auto" {
      const v = str("UNIFI_CONTROLLER", "auto");
      return v === "classic" || v === "unifi-os" ? v : "auto";
    },
    /** Self-hosted controllers have no API keys, so a leftover key is ignored there. */
    get apiKey() {
      return this.controller === "classic" ? "" : str("UNIFI_API_KEY");
    },
    get username() {
      return str("UNIFI_USERNAME");
    },
    get password() {
      return str("UNIFI_PASSWORD");
    },
    get site() {
      return str("UNIFI_SITE", "default");
    },
    get verifyTls() {
      return bool("UNIFI_VERIFY_TLS", false);
    },
    get intervalMin() {
      return Math.max(1, num("UNIFI_INTERVAL_MIN", 10));
    },
    get configured() {
      return Boolean(this.url && (this.apiKey || (this.username && this.password)));
    },
  },

  ad: {
    get url() {
      return str("AD_URL");
    },
    get bindUser() {
      return str("AD_BIND_USER");
    },
    get bindPassword() {
      return str("AD_BIND_PASSWORD");
    },
    get baseDn() {
      return str("AD_BASE_DN");
    },
    get computerFilter() {
      return str("AD_COMPUTER_FILTER", "(operatingSystem=*Server*)");
    },
    get staleDays() {
      return Math.max(1, num("AD_STALE_DAYS", 90));
    },
    get verifyTls() {
      return bool("AD_VERIFY_TLS", false);
    },
    get intervalMin() {
      return Math.max(5, num("AD_INTERVAL_MIN", 60));
    },
    /** UPN suffix for portal sign-in ("corp.example.com"): "jdoe" signs in as jdoe@corp.example.com. */
    get domain() {
      return str("AD_DOMAIN");
    },
    get loginEnabled() {
      return bool("AD_LOGIN", false) && Boolean(this.url && this.baseDn);
    },
    /** Group DN whose (nested) members may sign in. Empty = any enabled domain account. */
    get loginGroup() {
      return str("AD_LOGIN_GROUP");
    },
    get configured() {
      return Boolean(this.url && this.bindUser && this.bindPassword && this.baseDn);
    },
  },
};
