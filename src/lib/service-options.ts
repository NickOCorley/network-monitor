/** Service check choices and parsing, shared by the forms (client) and the server. No server imports. */
import type { ServiceKind } from "@/db/schema";

export const SERVICE_KINDS: { value: ServiceKind; label: string; hint: string }[] = [
  { value: "http", label: "Web page (HTTP/HTTPS)", hint: "Fetches a URL and checks the status code, and optionally text on the page." },
  { value: "tcp", label: "TCP port", hint: "Opens a connection to a port: SQL Server, RDP, SMTP, SSH, a line-of-business app." },
  { value: "dns", label: "DNS server", hint: "Asks the server to look up a name, optionally expecting a given address." },
  { value: "ldap", label: "Domain controller (LDAP)", hint: "Binds with the directory account from Settings → Active Directory and reads the DC's root entry." },
];

export const SERVICE_KIND_LABEL: Record<ServiceKind, string> = { http: "Web", tcp: "TCP", dns: "DNS", ldap: "LDAP" };

export const INTERVAL_OPTIONS = [
  { value: "30", label: "Every 30 seconds" },
  { value: "60", label: "Every minute" },
  { value: "300", label: "Every 5 minutes" },
  { value: "900", label: "Every 15 minutes" },
];

/** Well-known ports, so a TCP check can be named for what it is. */
export const WELL_KNOWN_PORTS: Record<number, string> = {
  21: "FTP",
  22: "SSH",
  23: "Telnet",
  25: "SMTP",
  53: "DNS",
  80: "HTTP",
  88: "Kerberos",
  110: "POP3",
  135: "RPC",
  143: "IMAP",
  389: "LDAP",
  443: "HTTPS",
  445: "SMB",
  465: "SMTPS",
  587: "SMTP submission",
  636: "LDAPS",
  993: "IMAPS",
  1433: "SQL Server",
  1521: "Oracle",
  3268: "Global catalog",
  3306: "MySQL",
  3389: "Remote Desktop",
  5432: "PostgreSQL",
  5985: "WinRM",
  5986: "WinRM (HTTPS)",
  8080: "HTTP (8080)",
  8443: "HTTPS (8443)",
  9100: "Printing (JetDirect)",
};

/**
 * "200-299, 401" → ranges. Null when it doesn't parse, so the form can say so. Each code must be a
 * real HTTP status (100–599).
 */
export function parseStatuses(spec: string): [number, number][] | null {
  const parts = spec.split(/[,\s]+/).filter(Boolean);
  if (!parts.length) return null;
  const out: [number, number][] = [];
  for (const p of parts) {
    const m = /^(\d{3})(?:-(\d{3}))?$/.exec(p);
    if (!m) return null;
    const a = Number(m[1]);
    const b = Number(m[2] ?? m[1]);
    if (a < 100 || b > 599 || b < a) return null;
    out.push([a, b]);
  }
  return out;
}

export const statusAllowed = (code: number, ranges: [number, number][]) => ranges.some(([a, b]) => code >= a && code <= b);

/** One line saying what a check looks at, for lists. */
export function serviceTarget(c: { kind: ServiceKind; target: string; port: number | null; query: string }, deviceIp?: string | null): string {
  const host = c.target || deviceIp || "?";
  if (c.kind === "http") return c.target;
  if (c.kind === "tcp") return `${host}:${c.port}`;
  if (c.kind === "dns") return `${c.query} via ${host}`;
  return `${c.port === 636 ? "ldaps" : "ldap"}://${host}${c.port && c.port !== 389 && c.port !== 636 ? `:${c.port}` : ""}`;
}
