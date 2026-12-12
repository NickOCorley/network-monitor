/** IP/MAC history rows: which MACs an address had, or which addresses a MAC had. Server component. */
import Link from "next/link";
import { mono, TableWrap, td, th } from "@/components/bits";
import type { HistoryRow } from "@/lib/ipam";
import { timeAgo } from "@/lib/format";
import { vendorFromMac } from "@/lib/net";
import { Badge } from "@/ui/components";
import { color, s } from "@/ui/theme";

const day = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export function HistoryTable({ rows, show, names, current, deviceByIp }: { rows: HistoryRow[]; show: "mac" | "ip"; names: Map<string, string>; current?: string | null; deviceByIp?: Map<string, number> }) {
  const now = Date.now();
  return (
    <TableWrap>
      <thead>
        <tr>
          <th style={th}>{show === "mac" ? "MAC address" : "IP address"}</th>
          <th style={th}>First seen</th>
          <th style={th}>Last seen</th>
          <th style={th}>Seen by</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const v = show === "mac" ? r.mac : r.ip;
          const vendor = show === "mac" ? vendorFromMac(r.mac) : null;
          const id = show === "ip" ? deviceByIp?.get(r.ip) : undefined;
          return (
            <tr key={`${r.ip}|${r.mac}`}>
              <td style={td}>
                {id ? (
                  <Link href={`/devices/${id}`} style={{ ...mono, color: color.link }}>
                    {v}
                  </Link>
                ) : (
                  <span style={mono}>{v}</span>
                )}{" "}
                {current && v === current ? <Badge tone="ok">Now</Badge> : null}
                {vendor ? <div style={{ ...s.small, fontSize: "0.78rem" }}>{vendor}</div> : null}
              </td>
              <td style={{ ...td, whiteSpace: "nowrap" }}>{day(r.firstSeenAt)}</td>
              <td style={{ ...td, whiteSpace: "nowrap" }}>{timeAgo(r.lastSeenAt, now)}</td>
              <td style={{ ...td, fontSize: "0.86rem" }}>{r.sources.map((x) => names.get(x) ?? x).join(", ")}</td>
            </tr>
          );
        })}
      </tbody>
    </TableWrap>
  );
}
