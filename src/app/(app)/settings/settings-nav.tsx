"use client";

import { usePathname } from "next/navigation";
import { HoverLink } from "@/components/interactive";
import { color, mix, radius, s, space } from "@/ui/theme";
import { SETTINGS_NAV, type SectionKey, type SectionStatus, type StatusTone } from "./sections";
import { scrollArea } from "@/components/scroll";

const dotColor: Record<StatusTone, string> = { ok: color.ok, bad: color.bad, off: color.faint, info: color.accentStrong };

function Dot({ tone }: { tone: StatusTone }) {
  const c = dotColor[tone];
  return <span aria-hidden="true" style={{ width: 8, height: 8, flex: "none", borderRadius: "50%", background: tone === "off" ? "transparent" : c, border: `2px solid ${c}`, boxSizing: "border-box" }} />;
}

const active = (href: string, pathname: string) => (href === "/settings" ? pathname === href : pathname === href || pathname.startsWith(`${href}/`));

/** Sidebar on wide screens ("side"), a scrollable row of pills on narrow ones ("strip"). */
export function SettingsNav({ variant, statuses }: { variant: "side" | "strip"; statuses: Partial<Record<SectionKey, SectionStatus>> }) {
  const pathname = usePathname();

  if (variant === "strip") {
    const items = SETTINGS_NAV.flatMap((g) => g.items);
    return (
      <nav aria-label="Settings sections" style={{ position: "relative", overflowX: "auto", ...scrollArea, WebkitOverflowScrolling: "touch", margin: "0 -4px", padding: 4 }}>
        <div style={{ ...s.row(space.xs), flexWrap: "nowrap" }}>
          {items.map((n) => {
            const on = active(n.href, pathname);
            const st = statuses[n.key];
            return (
              <HoverLink
                key={n.key}
                href={n.href}
                aria-current={on ? "page" : undefined}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  minHeight: 40,
                  padding: "0 14px",
                  borderRadius: radius.pill,
                  border: `1px solid ${on ? mix(color.accentStrong, 40) : color.border}`,
                  background: on ? color.accentSoft : color.surface,
                  color: on ? color.accentStrong : color.text,
                  textDecoration: "none",
                  fontSize: "0.9rem",
                  fontWeight: on ? 700 : 600,
                  whiteSpace: "nowrap",
                }}
                hoverStyle={on ? undefined : { background: color.sunken, borderColor: color.borderStrong }}
              >
                {st && st.tone !== "info" ? <Dot tone={st.tone} /> : null}
                {n.label}
                {st && st.tone !== "info" ? <span style={s.srOnly}>({st.label})</span> : null}
              </HoverLink>
            );
          })}
        </div>
      </nav>
    );
  }

  return (
    <nav aria-label="Settings sections" style={s.stack(space.md)}>
      {SETTINGS_NAV.map((g) => (
        <div key={g.group || "top"} style={s.stack(2)}>
          {g.group ? <p style={{ ...s.eyebrow, color: color.muted, fontSize: "0.72rem", padding: "0 12px 4px" }}>{g.group}</p> : null}
          {g.items.map((n) => {
            const on = active(n.href, pathname);
            const st = statuses[n.key];
            return (
              <HoverLink
                key={n.key}
                href={n.href}
                aria-current={on ? "page" : undefined}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 10,
                  minHeight: 44,
                  padding: "8px 12px",
                  borderRadius: radius.md,
                  background: on ? color.accentSoft : "transparent",
                  boxShadow: on ? `inset 3px 0 0 ${color.accentStrong}` : "none",
                  color: on ? color.accentStrong : color.text,
                  textDecoration: "none",
                  fontWeight: on ? 700 : 550,
                  fontSize: "0.95rem",
                }}
                hoverStyle={on ? undefined : { background: color.sunken, color: color.ink, transform: "translateX(2px)" }}
              >
                <span style={{ minWidth: 0 }}>{n.label}</span>
                {st && st.tone !== "info" ? (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: "0.75rem", fontWeight: 600, color: st.tone === "bad" ? color.bad : color.muted, whiteSpace: "nowrap" }}>
                    <Dot tone={st.tone} />
                    {st.label}
                  </span>
                ) : null}
              </HoverLink>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
