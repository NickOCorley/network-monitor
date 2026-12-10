/**
 * Active Directory over LDAP(S): computer inventory and portal sign-in.
 * Use ldaps://dc.example.local:636 (or ldap:// on 389 on a trusted network).
 */
import { Client } from "ldapts";
import { config } from "@/lib/config";

export type AdComputer = {
  dn: string;
  name: string;
  dnsHostName: string | null;
  os: string | null;
  osVersion: string | null;
  description: string | null;
  lastLogonAt: Date | null;
};

function client(): Client {
  return new Client({
    url: config.ad.url,
    timeout: 15000,
    connectTimeout: 8000,
    tlsOptions: { rejectUnauthorized: config.ad.verifyTls },
  });
}

/** AD stores timestamps as 100ns ticks since 1601-01-01. */
function fileTime(v: unknown): Date | null {
  const s = Array.isArray(v) ? v[0] : v;
  if (typeof s !== "string" && !Buffer.isBuffer(s)) return null;
  const raw = String(s);
  if (!/^\d+$/.test(raw) || raw === "0") return null;
  const ms = Number(BigInt(raw) / 10000n - 11644473600000n);
  return Number.isFinite(ms) && ms > 0 ? new Date(ms) : null;
}

const first = (v: unknown): string | null => {
  const x = Array.isArray(v) ? v[0] : v;
  return x === undefined || x === null || x === "" ? null : String(x);
};

/** Enabled computer accounts matching AD_COMPUTER_FILTER. */
export async function fetchComputers(): Promise<AdComputer[]> {
  if (!config.ad.configured) throw new Error("Active Directory is not configured");
  const c = client();
  try {
    await c.bind(config.ad.bindUser, config.ad.bindPassword);
    const filter = `(&(objectCategory=computer)(!(userAccountControl:1.2.840.113556.1.4.803:=2))${config.ad.computerFilter})`;
    const { searchEntries } = await c.search(config.ad.baseDn, {
      scope: "sub",
      filter,
      attributes: ["cn", "dNSHostName", "operatingSystem", "operatingSystemVersion", "description", "lastLogonTimestamp"],
      paged: { pageSize: 500 },
    });
    return searchEntries.map((e) => ({
      dn: e.dn,
      name: first(e.cn) ?? e.dn,
      dnsHostName: first(e.dNSHostName)?.toLowerCase() ?? null,
      os: first(e.operatingSystem),
      osVersion: first(e.operatingSystemVersion),
      description: first(e.description),
      lastLogonAt: fileTime(e.lastLogonTimestamp),
    }));
  } finally {
    await c.unbind().catch(() => {});
  }
}

const escapeFilter = (v: string) => v.replace(/[\\*()\0]/g, (ch) => `\\${ch.charCodeAt(0).toString(16).padStart(2, "0")}`);

/**
 * Checks a domain user's password by binding as them, then (if AD_LOGIN_GROUP is set) that they are
 * in that group, nested membership included. Returns the display name, or null if not allowed.
 */
export async function verifyDomainUser(username: string, password: string): Promise<string | null> {
  if (!config.ad.loginEnabled || !username || !password) return null;
  const upn = username.includes("@") || username.includes("\\") ? username : config.ad.domain ? `${username}@${config.ad.domain}` : username;
  const sam = upn.includes("\\") ? upn.split("\\")[1]! : upn.split("@")[0]!;

  const c = client();
  try {
    await c.bind(upn, password);
  } catch {
    await c.unbind().catch(() => {});
    return null;
  }
  try {
    const group = config.ad.loginGroup;
    const filter = group
      ? `(&(objectCategory=person)(sAMAccountName=${escapeFilter(sam)})(memberOf:1.2.840.113556.1.4.1941:=${escapeFilter(group)}))`
      : `(&(objectCategory=person)(sAMAccountName=${escapeFilter(sam)}))`;
    const { searchEntries } = await c.search(config.ad.baseDn, { scope: "sub", filter, attributes: ["displayName", "sAMAccountName"], sizeLimit: 1 });
    const entry = searchEntries[0];
    if (!entry) return null;
    return first(entry.displayName) ?? first(entry.sAMAccountName) ?? sam;
  } finally {
    await c.unbind().catch(() => {});
  }
}
