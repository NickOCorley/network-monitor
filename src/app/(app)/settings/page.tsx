import type { Metadata } from "next";
import { AutoRefresh } from "@/components/auto-refresh";
import { Facts, Panel } from "@/components/bits";
import { LiftCard } from "@/components/interactive";
import { loginMethods } from "@/lib/auth";
import { config } from "@/lib/config";
import { Badge } from "@/ui/components";
import { Icon } from "@/ui/icon";
import { color, radius, s, space } from "@/ui/theme";
import { SETTINGS_NAV, type StatusTone } from "./sections";
import { sectionStatuses } from "./shared";
import { hostCommand, hostWhere, onWindows } from "@/lib/host";

export const metadata: Metadata = { title: "Settings" };

const badgeTone: Record<StatusTone, "ok" | "bad" | "neutral" | "accent"> = { ok: "ok", bad: "bad", off: "neutral", info: "accent" };

export default async function SettingsOverview() {
  const statuses = await sectionStatuses();
  const login = await loginMethods();

  return (
    <>
      <AutoRefresh seconds={30} />
      {SETTINGS_NAV.filter((g) => g.group).map((g) => (
        <section key={g.group} style={s.stack(space.sm)} aria-labelledby={`grp-${g.group}`}>
          <h2 id={`grp-${g.group}`} style={{ ...s.eyebrow, color: color.muted, fontSize: "0.75rem" }}>
            {g.group}
          </h2>
          <div style={s.grid(250, space.md)}>
            {g.items.map((n) => {
              const st = statuses[n.key];
              return (
                <LiftCard key={n.key} href={n.href}>
                  <div style={{ ...s.stack(8), height: "100%", boxSizing: "border-box", padding: "16px 18px", background: color.surface, border: `1px solid ${color.border}`, borderRadius: radius.lg }}>
                    <div style={{ ...s.between(space.sm), flexWrap: "nowrap", alignItems: "flex-start" }}>
                      <h3 style={{ ...s.h3, fontSize: "1rem" }}>{n.label}</h3>
                      {st.label ? <Badge tone={badgeTone[st.tone]}>{st.label}</Badge> : null}
                    </div>
                    <p style={{ ...s.small, fontSize: "0.85rem" }}>{n.blurb}</p>
                    {st.summary ? <p style={{ fontSize: "0.85rem", lineHeight: 1.45, color: st.tone === "bad" ? color.bad : color.text, overflowWrap: "anywhere", margin: 0 }}>{st.summary}</p> : null}
                    <span style={{ ...s.row(4), marginTop: "auto", paddingTop: 4, fontSize: "0.85rem", fontWeight: 650, color: color.accentStrong }}>
                      {st.tone === "off" ? "Set up" : "Open"} <Icon name="arrowRight" size={15} />
                    </span>
                  </div>
                </LiftCard>
              );
            })}
          </div>
        </section>
      ))}

      <Panel title="This server">
        <div style={s.stack(space.md)}>
          <p style={s.small}>The database and the background poller are set up by the installer, not here. To change the portal&apos;s port{onWindows ? "" : " or network"}, run <code>{hostCommand("config")}</code> {hostWhere}.</p>
          <Facts
            items={[
              ["Sign-in", [login.local ? "Local admin account" : null, login.ad ? `Domain accounts${config.ad.loginGroup ? " in the allowed group" : ""}` : null].filter(Boolean).join(" · ") || "None"],
              ["Database", onWindows ? "Local PostgreSQL service" : "Local Postgres container"],
              ["Background poller", config.pollerEnabled ? "On" : "Off (POLLER_ENABLED=false)"],
            ]}
          />
        </div>
      </Panel>
    </>
  );
}
