/**
 * Active Directory over LDAP(S): computer inventory and portal sign-in.
 * Use ldaps://dc.example.local:636. Plain ldap:// on 389 only works where the DC allows unsigned binds
 * (no "LDAP server signing requirements" policy), which current Windows Server defaults don't.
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

function client(url = config.ad.url, verifyTls = config.ad.verifyTls, timeout = 15000): Client {
  return new Client({
    url,
    timeout,
    connectTimeout: Math.min(8000, timeout),
    // ldapts switches to TLS whenever tlsOptions is set, even for ldap:// URLs, so only pass it for ldaps://.
    ...(/^ldaps:/i.test(url) ? { tlsOptions: { rejectUnauthorized: verifyTls } } : {}),
  });
}

/** "DC=corp,DC=example,DC=com" → "corp.example.com". */
function domainFromDn(dn: string): string {
  return [...dn.matchAll(/DC=([^,]+)/gi)].map((m) => m[1]!.trim()).join(".");
}

/** The UPN suffix for bare account names: AD_DOMAIN, or the search base's DC= parts. */
function upnSuffix(): string {
  return config.ad.domain || domainFromDn(config.ad.baseDn);
}

/**
 * AD's simple bind needs a UPN (user@domain), DOMAIN\user or a full DN. A bare "svc-netmon" fails, so
 * it gets the domain added.
 */
function bindName(user: string): string {
  if (/[@\\=]/.test(user)) return user;
  const suffix = upnSuffix();
  return suffix ? `${user}@${suffix}` : user;
}

/** Turns the usual LDAP failures into something actionable. */
function explain(err: unknown, url = config.ad.url): Error {
  const e = err as Error & { code?: number | string };
  const msg = e?.message ?? String(err);
  if (/before secure TLS connection was established|ECONNRESET/i.test(msg) && /^ldaps:/i.test(url))
    return new Error("The domain controller closed the TLS connection. LDAPS needs a certificate on the DC (from AD Certificate Services or another CA). Use ldap://<dc>:389 instead, or install one.");
  if (/self[- ]signed|unable to verify|certificate|altnames/i.test(msg))
    return new Error(`The DC's certificate wasn't trusted (${msg}). Turn off "Verify the DC's TLS certificate", or add your CA to the VM.`);
  if (/data 52e|InvalidCredentials|code: 49|\b49\b.*credentials/i.test(msg) || e?.code === 49)
    return new Error(`Wrong user name or password for ${bindName(config.ad.bindUser)}.`);
  if (/data 533/i.test(msg)) return new Error("The bind account is disabled.");
  if (/data 532|data 773/i.test(msg)) return new Error("The bind account's password has expired or must be changed.");
  if (/data 775/i.test(msg)) return new Error("The bind account is locked out.");
  if (/strong(er)? auth|StrongerAuthRequired|code: 8\b/i.test(msg) || e?.code === 8)
    return new Error("This DC requires LDAP signing, so plain ldap:// binds are refused. Use ldaps://<dc>:636 (the DC needs a certificate).");
  if (/ENOTFOUND|EAI_AGAIN/i.test(msg)) return new Error(`Can't resolve ${new URL(url).hostname}. Check the server name, or set DNS servers under Settings → Network and DNS.`);
  if (/ECONNREFUSED/i.test(msg)) return new Error(`Nothing is listening on ${new URL(url).host}. Check the port: 389 for ldap://, 636 for ldaps://.`);
  if (/timeout|ETIMEDOUT/i.test(msg)) return new Error(`No answer from ${new URL(url).host}. Check the firewall between the VM and the DC.`);
  if (/NoSuchObject|code: 32\b/i.test(msg) || e?.code === 32) return new Error(`The search base "${config.ad.baseDn}" doesn't exist on this domain.`);
  return e instanceof Error ? e : new Error(msg);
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
    await c.bind(bindName(config.ad.bindUser), config.ad.bindPassword);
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
  } catch (err) {
    throw explain(err);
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
  const upn = bindName(username);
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

/**
 * A service check on one domain controller: binds with the directory account from Settings →
 * Active Directory (anonymously when there is none) and reads the root DSE, which every DC answers.
 * Returns the DC's own name.
 */
export async function checkDomainController(url: string, verifyTls: boolean, timeout = 10000): Promise<string> {
  const c = client(url, verifyTls, timeout);
  try {
    if (config.ad.bindUser && config.ad.bindPassword) await c.bind(bindName(config.ad.bindUser), config.ad.bindPassword);
    const { searchEntries } = await c.search("", { scope: "base", filter: "(objectClass=*)", attributes: ["dnsHostName"] });
    const name = first(searchEntries[0]?.dnsHostName);
    return `${name ?? new URL(url).hostname}${config.ad.bindUser ? "" : " (anonymous: no directory account to test a bind with)"}`;
  } catch (err) {
    throw explain(err, url);
  } finally {
    await c.unbind().catch(() => {});
  }
}

/** Every domain controller in the directory (computer accounts with SERVER_TRUST_ACCOUNT), by DNS name. */
export async function fetchDomainControllers(): Promise<string[]> {
  if (!config.ad.configured) throw new Error("Active Directory is not configured");
  const c = client();
  try {
    await c.bind(bindName(config.ad.bindUser), config.ad.bindPassword);
    const { searchEntries } = await c.search(config.ad.baseDn, {
      scope: "sub",
      filter: "(&(objectCategory=computer)(userAccountControl:1.2.840.113556.1.4.803:=8192))",
      attributes: ["dNSHostName", "cn"],
    });
    return searchEntries.map((e) => (first(e.dNSHostName) ?? first(e.cn) ?? "").toLowerCase()).filter(Boolean);
  } catch (err) {
    throw explain(err);
  } finally {
    await c.unbind().catch(() => {});
  }
}
