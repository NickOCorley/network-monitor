import type { CSSProperties } from "react";
import Link from "next/link";
import { TableWrap, mono, td, th } from "@/components/bits";
import { SEVERITY_NAMES } from "@/lib/syslog";
import { Badge } from "@/ui/components";
import { color, font, radius, s } from "@/ui/theme";
import { scrollArea } from "./scroll";

export type LogRow = { id: number; at: Date; source: string; kind: "syslog" | "trap"; severity: number; host: string | null; app: string | null; message: string; deviceId: number | null; deviceName: string | null };

const tone = (sev: number) => (sev <= 3 ? "bad" : sev === 4 ? "warn" : "neutral");
const time = (d: Date) => d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

export const codeBlock: CSSProperties = {
  fontFamily: font.mono,
  fontSize: "0.82rem",
  lineHeight: 1.55,
  margin: 0,
  padding: "12px 14px",
  background: color.sunken,
  borderRadius: radius.sm,
  overflowX: "auto",
  ...scrollArea,
  whiteSpace: "pre",
  color: color.ink,
};

/** Syslog messages and traps, newest first. `showFrom` adds the sender column (off on a device's own page). */
export function LogTable({ rows, showFrom = true }: { rows: LogRow[]; showFrom?: boolean }) {
  return (
    <TableWrap>
      <thead>
        <tr>
          <th style={th}>Time</th>
          {showFrom ? <th style={th}>From</th> : null}
          <th style={th}>Level</th>
          <th style={th}>Program</th>
          <th style={th}>Message</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td style={{ ...td, whiteSpace: "nowrap", fontSize: "0.82rem", fontVariantNumeric: "tabular-nums" }} title={r.at.toISOString()}>
              {time(r.at)}
            </td>
            {showFrom ? (
              <td style={{ ...td, fontSize: "0.86rem", minWidth: 120 }}>
                {r.deviceId !== null ? (
                  <Link href={`/logs?device=${r.deviceId}`} style={{ color: color.link, textDecoration: "none", fontWeight: 600 }}>
                    {r.deviceName ?? r.source}
                  </Link>
                ) : (
                  <Link href={`/logs?source=${encodeURIComponent(r.source)}`} style={{ ...mono, color: color.link, textDecoration: "none" }}>
                    {r.source}
                  </Link>
                )}
                {r.deviceId !== null ? <div style={{ ...mono, fontSize: "0.74rem", color: color.muted }}>{r.source}</div> : r.host ? <div style={{ ...s.small, fontSize: "0.76rem" }}>{r.host}</div> : null}
              </td>
            ) : null}
            <td style={td}>
              <Badge tone={tone(r.severity)} style={{ padding: "1px 8px", fontSize: "0.74rem" }}>
                {r.kind === "trap" ? "Trap · " : ""}
                {SEVERITY_NAMES[r.severity] ?? r.severity}
              </Badge>
            </td>
            <td style={{ ...td, ...mono, fontSize: "0.78rem", color: color.muted, maxWidth: 180, overflowWrap: "anywhere" }}>{r.app ?? "—"}</td>
            <td style={{ ...td, ...mono, fontSize: "0.8rem", whiteSpace: "pre-wrap", overflowWrap: "anywhere", minWidth: 280 }}>{r.message}</td>
          </tr>
        ))}
      </tbody>
    </TableWrap>
  );
}

/** How to point devices at the receiver, for the Logs page and its settings. */
export function LogSetup({ address }: { address: string }) {
  const steps: [string, string][] = [
    ["Cisco IOS / IOS-XE", `logging host ${address}\nlogging trap warnings\nsnmp-server host ${address} version 2c <community>\nsnmp-server enable traps snmp coldstart warmstart linkdown linkup`],
    ["Linux (rsyslog)", `# /etc/rsyslog.d/90-monitor.conf, then: systemctl restart rsyslog\n*.warning @${address}:514`],
    ["Windows", "Windows doesn't send syslog itself: use an agent such as NXLog or the Event Log to syslog tools,\npointed at the address above on UDP 514."],
  ];
  return (
    <div style={s.stack(12)}>
      <p style={{ ...s.small, margin: 0 }}>
        Point devices at <span style={mono}>{address}</span>: syslog on UDP 514 and SNMP traps (v1 or v2c) on UDP 162. Firewalls, NAS boxes and UniFi have it under their log or SNMP settings (&ldquo;remote syslog server&rdquo;, &ldquo;trap receiver&rdquo;). Messages from an address the monitor knows show on that device&apos;s page.
      </p>
      {steps.map(([title, code]) => (
        <div key={title} style={s.stack(6)}>
          <strong style={{ fontSize: "0.9rem", color: color.ink }}>{title}</strong>
          <pre style={codeBlock}>{code}</pre>
        </div>
      ))}
    </div>
  );
}
