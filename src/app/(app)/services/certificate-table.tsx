/** TLS certificates from the daily scan, soonest to expire first. Server component. */
import { asc, eq } from "drizzle-orm";
import Link from "next/link";
import { db } from "@/db";
import { certificates, devices, type Certificate, type Device } from "@/db/schema";
import { mono, rowLink, TableWrap, td, th } from "@/components/bits";
import { HoverRow } from "@/components/interactive";
import { displayName } from "@/poller/inventory";
import { Badge } from "@/ui/components";
import { color, s } from "@/ui/theme";

export type CertificateRow = { c: Certificate; d: Device | null };

export async function loadCertificates(deviceId?: number): Promise<CertificateRow[]> {
  return db()
    .select({ c: certificates, d: devices })
    .from(certificates)
    .leftJoin(devices, eq(devices.id, certificates.deviceId))
    .where(deviceId ? eq(certificates.deviceId, deviceId) : undefined)
    .orderBy(asc(certificates.validTo));
}

const DAY = 86_400_000;

function Expiry({ c, now }: { c: Certificate; now: number }) {
  const days = Math.floor((c.validTo.getTime() - now) / DAY);
  const date = c.validTo.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  // Self-signed certificates aren't warned about, so they don't get warning colors either.
  const tone = c.selfSigned ? "neutral" : days < 0 || days <= 7 ? "bad" : days <= 30 ? "warn" : "ok";
  const words = days < 0 ? `Expired ${-days === 1 ? "yesterday" : `${-days} days ago`}` : days === 0 ? "Expires today" : `${days} day${days === 1 ? "" : "s"} left`;
  return (
    <>
      <Badge tone={tone}>{words}</Badge>
      <div style={{ ...s.small, fontSize: "0.78rem", marginTop: 3, whiteSpace: "nowrap" }}>{date}</div>
    </>
  );
}

const where = (c: Certificate) => (c.port === 3389 ? "Remote Desktop" : c.port === 636 ? "LDAPS" : c.port === 443 ? "HTTPS" : `Port ${c.port}`);

export function CertificateTable({ rows, showDevice }: { rows: CertificateRow[]; showDevice: boolean }) {
  const now = Date.now();
  return (
    <TableWrap>
      <thead>
        <tr>
          <th style={th}>Certificate</th>
          {showDevice ? <th style={th}>Device</th> : null}
          <th style={th}>Where</th>
          <th style={th}>Issued by</th>
          <th style={th}>Expires</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ c, d }) => {
          const extra = c.names.filter((n) => n.toLowerCase() !== c.subject.toLowerCase());
          return (
            <HoverRow key={c.id}>
              <td style={{ ...td, minWidth: 200 }}>
                <strong style={{ color: color.ink, overflowWrap: "anywhere" }}>{c.subject || "(no name)"}</strong>
                {extra.length ? (
                  <div style={{ ...s.small, fontSize: "0.78rem", overflowWrap: "anywhere" }} title={extra.join(", ")}>
                    also {extra.slice(0, 3).join(", ")}
                    {extra.length > 3 ? ` +${extra.length - 3}` : ""}
                  </div>
                ) : null}
                {c.nameOk === false ? <div style={{ fontSize: "0.8rem", color: color.bad }}>Doesn&apos;t cover {c.host}</div> : null}
              </td>
              {showDevice ? (
                <td style={td}>
                  {d ? (
                    <Link href={`/devices/${d.id}#certificates`} style={rowLink}>
                      {displayName(d)}
                    </Link>
                  ) : (
                    <span style={{ ...mono, fontSize: "0.82rem" }}>{c.host}</span>
                  )}
                </td>
              ) : null}
              <td style={{ ...td, whiteSpace: "nowrap" }}>
                {where(c)}
                <div style={{ ...mono, fontSize: "0.76rem", color: color.muted }}>
                  {c.host}:{c.port}
                </div>
              </td>
              <td style={{ ...td, minWidth: 160, fontSize: "0.88rem" }}>{c.selfSigned ? <span style={s.small}>Self-signed</span> : c.issuer || "—"}</td>
              <td style={td}>
                <Expiry c={c} now={now} />
              </td>
            </HoverRow>
          );
        })}
      </tbody>
    </TableWrap>
  );
}
