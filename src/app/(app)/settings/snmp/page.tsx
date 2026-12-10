import type { Metadata } from "next";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { snmpProfiles } from "@/db/schema";
import { Empty, Panel, TableWrap, td, th } from "@/components/bits";
import { HoverRow } from "@/components/interactive";
import { color, s, space } from "@/ui/theme";
import { AddProfileForm, DeleteProfile } from "../settings-forms";
import { JobsTable } from "../shared";

export const metadata: Metadata = { title: "SNMP · Settings" };

export default async function SnmpPage() {
  const profiles = await db().select().from(snmpProfiles).orderBy(asc(snmpProfiles.priority), asc(snmpProfiles.id));
  return (
    <>
      <Panel title="SNMP profiles" pad={false}>
        <div style={{ padding: "14px 18px 0" }}>
          <p style={s.small}>
            Discovery tries these in order (lowest priority number first) against every device that answers ping and has no profile yet. Use one profile per set of credentials, for example your switches&apos;
            community, the Sophos firewall&apos;s, and an SNMPv3 user.
          </p>
        </div>
        {profiles.length === 0 ? (
          <Empty title="No SNMP profiles yet">Without one, devices are only pinged. Add a profile to get uptime, interfaces, traffic and switch-port locations.</Empty>
        ) : (
          <div style={{ paddingTop: 14 }}>
            <TableWrap>
              <thead>
                <tr>
                  <th style={th}>Priority</th>
                  <th style={th}>Name</th>
                  <th style={th}>Version</th>
                  <th style={th}>Credentials</th>
                  <th style={th}>Port</th>
                  <th style={th}>
                    <span style={s.srOnly}>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {profiles.map((p) => (
                  <HoverRow key={p.id}>
                    <td style={td}>{p.priority}</td>
                    <td style={{ ...td, fontWeight: 650, color: color.ink }}>{p.name}</td>
                    <td style={td}>v{p.version}</td>
                    <td style={td}>
                      {p.version === "3"
                        ? `${p.username} · ${p.authProtocol === "none" ? "no auth" : p.authProtocol.toUpperCase()} · ${p.privProtocol === "none" ? "no privacy" : p.privProtocol.toUpperCase()}`
                        : `Community ${"•".repeat(Math.min(8, p.community.length))}`}
                    </td>
                    <td style={td}>{p.port}</td>
                    <td style={{ ...td, textAlign: "right" }}>
                      <DeleteProfile id={p.id} name={p.name} />
                    </td>
                  </HoverRow>
                ))}
              </tbody>
            </TableWrap>
          </div>
        )}
      </Panel>

      <Panel title="Add a profile">
        <div style={s.stack(space.md)}>
          <AddProfileForm />
        </div>
      </Panel>

      <JobsTable names={["snmp-discover", "snmp-poll", "snmp-tables"]} title="SNMP jobs" />
    </>
  );
}
