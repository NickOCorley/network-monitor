/** Naming SNMP traps and summing up their contents for the Logs page. Pure. */

export type TrapVarbind = { oid: string; value: unknown };
export type TrapInfo = { oid: string; name: string; severity: number; message: string; ifIndex: number | null };

const SYS_UPTIME = "1.3.6.1.2.1.1.3.0";
const TRAP_OID = "1.3.6.1.6.3.1.1.4.1.0";
const TRAP_ENTERPRISE = "1.3.6.1.6.3.1.1.4.3.0";

/** Severity uses the syslog scale: 2 critical … 6 info. Restarts are 2, link changes 5 and 6. */
const KNOWN: Record<string, { name: string; severity: number; text: string }> = {
  "1.3.6.1.6.3.1.1.5.1": { name: "coldStart", severity: 2, text: "Restarted (cold start)" },
  "1.3.6.1.6.3.1.1.5.2": { name: "warmStart", severity: 2, text: "Restarted (warm start)" },
  "1.3.6.1.6.3.1.1.5.3": { name: "linkDown", severity: 5, text: "Link down" },
  "1.3.6.1.6.3.1.1.5.4": { name: "linkUp", severity: 6, text: "Link up" },
  "1.3.6.1.6.3.1.1.5.5": { name: "authenticationFailure", severity: 4, text: "SNMP request with a wrong community or credentials" },
  "1.3.6.1.6.3.1.1.5.6": { name: "egpNeighborLoss", severity: 4, text: "EGP neighbor lost" },
  "1.3.6.1.2.1.15.7.2": { name: "bgpBackwardTransition", severity: 3, text: "BGP session dropped" },
  "1.3.6.1.2.1.33.2.1": { name: "upsTrapOnBattery", severity: 2, text: "UPS on battery" },
  "1.3.6.1.2.1.33.2.2": { name: "upsTrapTestCompleted", severity: 6, text: "UPS self-test finished" },
  "1.3.6.1.2.1.33.2.3": { name: "upsTrapAlarmEntryAdded", severity: 3, text: "UPS alarm" },
  "1.3.6.1.2.1.33.2.4": { name: "upsTrapAlarmEntryRemoved", severity: 5, text: "UPS alarm cleared" },
  "1.3.6.1.4.1.318.0.5": { name: "upsOnBattery", severity: 2, text: "UPS on battery" },
  "1.3.6.1.4.1.318.0.7": { name: "lowBattery", severity: 2, text: "UPS battery low" },
  "1.3.6.1.4.1.318.0.9": { name: "powerRestored", severity: 5, text: "UPS back on mains power" },
  "1.3.6.1.4.1.9.9.43.2.0.1": { name: "ciscoConfigManEvent", severity: 5, text: "Configuration changed" },
};

const NAMES: [string, string][] = [
  ["1.3.6.1.2.1.2.2.1.1.", "ifIndex."],
  ["1.3.6.1.2.1.2.2.1.2.", "ifDescr."],
  ["1.3.6.1.2.1.2.2.1.7.", "ifAdminStatus."],
  ["1.3.6.1.2.1.2.2.1.8.", "ifOperStatus."],
  ["1.3.6.1.2.1.31.1.1.1.1.", "ifName."],
  ["1.3.6.1.2.1.31.1.1.1.18.", "ifAlias."],
  ["1.3.6.1.4.1.", "enterprises."],
  ["1.3.6.1.2.1.", "mib-2."],
];
const shortOid = (oid: string) => {
  for (const [prefix, name] of NAMES) if (oid.startsWith(prefix)) return name + oid.slice(prefix.length);
  return oid;
};

/** Printable text stays text; anything else is shown as hex. */
export function varbindText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (Buffer.isBuffer(v)) {
    const s = v.toString("utf8");
    return /^[\x20-\x7e\t\u00a0-\uffff]*$/.test(s) && !s.includes("\uFFFD") ? s : v.toString("hex").replace(/(..)(?!$)/g, "$1:");
  }
  if (typeof v === "bigint") return v.toString();
  return String(v);
}

/**
 * v1 traps name themselves with generic and specific numbers; they map to the v2 OIDs (RFC 3584),
 * so both versions read the same.
 */
export function trapOid(pdu: { enterprise?: string; generic?: number; specific?: number; varbinds?: TrapVarbind[] }): string {
  if (typeof pdu.generic === "number") {
    if (pdu.generic < 6) return `1.3.6.1.6.3.1.1.5.${pdu.generic + 1}`;
    return `${pdu.enterprise ?? "0"}.0.${pdu.specific ?? 0}`;
  }
  const v = pdu.varbinds?.find((b) => b.oid === TRAP_OID)?.value;
  return v === undefined ? "unknown" : varbindText(v);
}

export function describeTrap(oid: string, varbinds: TrapVarbind[], ifName?: (ifIndex: number) => string | undefined): TrapInfo {
  const known = KNOWN[oid];
  const rest = varbinds.filter((b) => b.oid !== SYS_UPTIME && b.oid !== TRAP_OID && b.oid !== TRAP_ENTERPRISE);
  const ifIndexBind = rest.find((b) => b.oid.startsWith("1.3.6.1.2.1.2.2.1.1."));
  const ifIndex = ifIndexBind ? Number(varbindText(ifIndexBind.value)) || null : null;
  if (known && (known.name === "linkDown" || known.name === "linkUp")) {
    const named = (ifIndex !== null ? ifName?.(ifIndex) : undefined) ?? varbindText(rest.find((b) => /^1\.3\.6\.1\.2\.1\.(31\.1\.1\.1\.1|2\.2\.1\.2)\./.test(b.oid))?.value);
    const alias = varbindText(rest.find((b) => b.oid.startsWith("1.3.6.1.2.1.31.1.1.1.18."))?.value);
    const port = named || (ifIndex !== null ? `ifIndex ${ifIndex}` : "a port");
    return { oid, name: known.name, severity: known.severity, ifIndex, message: `${known.text}: ${port}${alias ? ` (${alias})` : ""}` };
  }
  const details = rest
    .slice(0, 8)
    .map((b) => `${shortOid(b.oid)} = ${varbindText(b.value).slice(0, 200)}`)
    .join("; ");
  const head = known?.text ?? `Trap ${shortOid(oid)}`;
  return { oid, name: known?.name ?? shortOid(oid), severity: known?.severity ?? 4, ifIndex, message: details ? `${head}: ${details}` : head };
}
