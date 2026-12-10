import type { Metadata } from "next";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { jobs, snmpProfiles } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Facts, Page, PageHead, Panel, TableWrap, td, th } from "@/components/bits";
import { loginMethods, requireUser } from "@/lib/auth";
import { config } from "@/lib/config";
import { timeAgo } from "@/lib/format";
import { JOB_NAMES, jobDefs } from "@/lib/job-defs";
import { Badge } from "@/ui/components";
import { color, s, space } from "@/ui/theme";
import { SECTIONS, SETTING_FIELDS, type SettingSection } from "@/lib/settings-fields";
import { isUnreadable, portalValue, settingSource } from "@/lib/settings-store";
import { AddProfileForm, DeleteProfile, RunJob } from "./settings-forms";
import { SettingsSectionForm, type FieldState } from "./settings-section";

/** What each field currently is (portal → .env → default). Secrets only report whether one is set. */
function fieldStates(section: SettingSection): FieldState[] {
  return SETTING_FIELDS.filter((f) => f.section === section).map((field) => {
    const source = settingSource(field.key);
    const current = portalValue(field.key) ?? process.env[field.key]?.trim() ?? field.default;
    if (field.type === "secret") return { field, value: "", source, secretSet: Boolean(current), unreadable: isUnreadable(field.key) };
    return { field, value: current === "" && source !== "portal" ? field.default : current, source };
  });
}

const sectionNav: { id: string; label: string }[] = [
  { id: "jobs", label: "Jobs" },
  { id: "ad", label: "Active Directory" },
  { id: "unifi", label: "UniFi" },
  { id: "snmp", label: "SNMP" },
  { id: "network", label: "Network and DNS" },
  { id: "monitoring", label: "Monitoring" },
];

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  await requireUser();
  const now = Date.now();
  const jobRows = new Map((await db().select().from(jobs)).map((j) => [j.name, j]));
  const profiles = await db().select().from(snmpProfiles).orderBy(asc(snmpProfiles.priority), asc(snmpProfiles.id));
  const login = loginMethods();

  return (
    <Page>
      <AutoRefresh seconds={30} />
      <PageHead title="Settings" intro="Connections, credentials and timing. Changes apply within a few seconds, no restart needed. Passwords and keys are stored encrypted." />
      <nav aria-label="Settings sections" style={s.row(space.xs)}>
        {sectionNav.map((n) => (
          <a key={n.id} href={`#${n.id}`} style={{ display: "inline-flex", alignItems: "center", minHeight: 36, padding: "0 14px", borderRadius: 999, border: `1px solid ${color.border}`, background: color.surface, color: color.text, textDecoration: "none", fontSize: "0.9rem", fontWeight: 600 }}>
            {n.label}
          </a>
        ))}
      </nav>

      <Panel title="Background jobs" pad={false} id="jobs">
        <TableWrap>
          <thead>
            <tr>
              <th style={th}>Job</th>
              <th style={th}>Last run</th>
              <th style={th}>Result</th>
              <th style={th}>
                <span style={s.srOnly}>Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {JOB_NAMES.map((name) => {
              const def = jobDefs[name];
              const row = jobRows.get(name);
              const enabled = def.enabled();
              const requested = Boolean(row?.requestedAt && (!row.startedAt || row.requestedAt > row.startedAt));
              return (
                <tr key={name}>
                  <td style={{ ...td, minWidth: 220 }}>
                    <strong style={{ color: color.ink }}>{def.label}</strong>
                    <div style={{ ...s.small, fontSize: "0.8rem" }}>{def.description}</div>
                  </td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>
                    {row?.startedAt ? timeAgo(row.startedAt, now) : "Not yet"}
                    {row?.durationMs ? <div style={{ ...s.small, fontSize: "0.8rem" }}>took {(row.durationMs / 1000).toFixed(1)}s</div> : null}
                  </td>
                  <td style={{ ...td, minWidth: 240 }}>
                    {!enabled ? (
                      <>
                        <Badge>Not configured</Badge>
                        <div style={{ ...s.small, fontSize: "0.8rem", marginTop: 4 }}>{def.disabledReason}</div>
                      </>
                    ) : row?.ok === false ? (
                      <>
                        <Badge tone="bad">Failed</Badge>
                        <div style={{ fontSize: "0.85rem", marginTop: 4, color: color.bad, overflowWrap: "anywhere" }}>{row.message}</div>
                      </>
                    ) : row?.ok ? (
                      <>
                        <Badge tone="ok">OK</Badge>
                        <div style={{ ...s.small, fontSize: "0.85rem", marginTop: 4 }}>{row.message}</div>
                      </>
                    ) : (
                      <span style={s.small}>Waiting for first run</span>
                    )}
                  </td>
                  <td style={{ ...td, textAlign: "right" }}>{enabled ? <RunJob name={name} label={def.label} requested={requested} /> : null}</td>
                </tr>
              );
            })}
          </tbody>
        </TableWrap>
      </Panel>

      {(["ad", "unifi"] as const).map((sec) => (
        <Panel key={sec} title={SECTIONS[sec].title} id={sec}>
          <div style={s.stack(space.md)}>
            <p style={s.small}>{SECTIONS[sec].intro}</p>
            <SettingsSectionForm section={sec} fields={fieldStates(sec)} testLabel="Save and test connection" />
          </div>
        </Panel>
      ))}

      <Panel title="SNMP profiles" pad={false} id="snmp">
        <div style={{ padding: "14px 18px 0" }}>
          <p style={s.small}>
            Discovery tries these in order (lowest priority number first) against every device that answers ping and has no profile yet. Use one profile per set of credentials, for example your switches&apos;
            community, the Sophos firewall&apos;s, and an SNMPv3 user.
          </p>
        </div>
        {profiles.length === 0 ? (
          <Empty title="No SNMP profiles yet">Without one, devices are only pinged. Add a profile to get uptime, interfaces, traffic and switch-port locations.</Empty>
        ) : (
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
                <tr key={p.id}>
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
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )}
        <div style={{ padding: 18, borderTop: `1px solid ${color.border}` }}>
          <h3 style={{ ...s.h3, fontSize: "1rem", marginBottom: space.md }}>Add a profile</h3>
          <AddProfileForm />
        </div>
      </Panel>

      {(["network", "monitoring"] as const).map((sec) => (
        <Panel key={sec} title={SECTIONS[sec].title} id={sec}>
          <div style={s.stack(space.md)}>
            <p style={s.small}>{SECTIONS[sec].intro}</p>
            <SettingsSectionForm section={sec} fields={fieldStates(sec)} />
          </div>
        </Panel>
      ))}

      <Panel title="Set in the server's .env file">
        <Facts
          items={[
            ["Sign-in", [login.local ? `Local admin (${process.env.ADMIN_USERNAME?.trim() || "admin"})` : null, login.ad ? `Domain accounts${config.ad.loginGroup ? " in the allowed group" : ""}` : null].filter(Boolean).join(" · ") || "None"],
            ["Database", "Local Postgres container (POSTGRES_PASSWORD)"],
            ["Background poller", config.pollerEnabled ? "On" : "Off (POLLER_ENABLED=false)"],
          ]}
        />
      </Panel>
    </Page>
  );
}
