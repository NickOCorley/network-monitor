/** Small server-rendered building blocks shared by the portal pages. Built from theme tokens only. */
import type { CSSProperties, ReactNode } from "react";
import type { DeviceStatus } from "@/db/schema";
import { sourceLabels } from "@/lib/format";
import { Container } from "@/ui/components";
import { HoverLink, LiftCard, PulseDot } from "./interactive";
import { color, font, mix, radius, s, shadow, space } from "@/ui/theme";
import { scrollArea } from "./scroll";

/** Page wrapper: wide container with consistent top/bottom padding. */
export function Page({ children }: { children: ReactNode }) {
  return (
    <Container style={{ maxWidth: 1440, paddingTop: space.lg, paddingBottom: space.xxl }}>
      <div style={s.stack(space.lg)}>{children}</div>
    </Container>
  );
}

export function PageHead({ title, intro, actions, back }: { title: ReactNode; intro?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } }) {
  return (
    <div style={s.stack(space.sm)}>
      {back ? (
        <HoverLink
          href={back.href}
          style={{ ...s.small, alignSelf: "flex-start", display: "inline-flex", gap: 6, padding: "4px 10px 4px 8px", marginLeft: -8, borderRadius: radius.pill, color: color.link, textDecoration: "none", fontWeight: 600 }}
          hoverStyle={{ background: color.accentSoft }}
        >
          ← {back.label}
        </HoverLink>
      ) : null}
      <div style={s.between(space.md)}>
        <h1 style={{ ...s.h2, fontSize: "clamp(1.5rem, 3vw, 2rem)", overflowWrap: "anywhere" }}>{title}</h1>
        {actions ? <div style={s.row(space.sm)}>{actions}</div> : null}
      </div>
      {intro ? <p style={s.small}>{intro}</p> : null}
    </div>
  );
}

/** White panel with an optional title row. */
export function Panel({ title, actions, children, pad = true, id, style, bodyStyle }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; pad?: boolean; id?: string; style?: CSSProperties; bodyStyle?: CSSProperties }) {
  return (
    <section id={id} style={{ scrollMarginTop: 80, background: color.surface, border: `1px solid ${color.border}`, borderRadius: radius.lg, boxShadow: shadow.card, minWidth: 0, ...style }}>
      {title ? (
        <div style={{ ...s.between(space.sm), padding: "14px 18px", borderBottom: `1px solid ${color.border}` }}>
          <h2 style={{ ...s.h3, fontSize: "1rem" }}>{title}</h2>
          {actions}
        </div>
      ) : null}
      <div style={pad ? { padding: 18, ...bodyStyle } : bodyStyle}>{children}</div>
    </section>
  );
}

const statusStyle: Record<DeviceStatus, { fg: string; bg: string; label: string }> = {
  up: { fg: color.ok, bg: color.okBg, label: "Up" },
  down: { fg: color.bad, bg: color.badBg, label: "Down" },
  unknown: { fg: color.muted, bg: color.sunken, label: "Not checked" },
};

/** Status is never color alone: dot + word. */
export function StatusPill({ status, paused, hidden }: { status: DeviceStatus; paused?: boolean; /** Hidden devices aren't monitored either; this says why it isn't checked. */ hidden?: boolean }) {
  if (hidden) paused = true;
  const st = paused ? { fg: color.muted, bg: color.sunken, label: hidden ? "Hidden" : "Paused" } : statusStyle[status];
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "2px 9px",
        borderRadius: radius.pill,
        background: st.bg,
        color: st.fg,
        border: `1px solid ${mix(st.fg, 25)}`,
        fontSize: "0.8rem",
        fontWeight: 650,
        whiteSpace: "nowrap",
      }}
    >
      {status === "down" && !paused ? <PulseDot tint={st.fg} /> : <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: st.fg }} />}
      {st.label}
    </span>
  );
}

export function Sources({ sources }: { sources: string[] }) {
  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", gap: 4 }}>
      {sources.map((src) => (
        <span key={src} style={{ fontSize: "0.72rem", fontWeight: 650, padding: "1px 7px", borderRadius: radius.sm, background: color.sunken, color: color.text, whiteSpace: "nowrap" }}>
          {sourceLabels[src] ?? src}
        </span>
      ))}
    </span>
  );
}

/** A headline number. Optional tone colors a short bar on the left, plus the label carries the meaning. */
const STAT_ICONS = {
  up: "M22 12h-4l-3 9L9 3l-3 9H2",
  down: "M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  devices: "M4 5h16v10H4zM2 19h20M9 15v4M15 15v4",
  new: "M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8",
  globe: "M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20",
} as const;

/** Headline number tile: a tinted icon chip carries the tone, the label says what it counts. */
export function Stat({ label, value, detail, tone, href, icon }: { label: string; value: ReactNode; detail?: ReactNode; tone?: "ok" | "bad" | "warn" | "accent" | "info"; href?: string; icon?: keyof typeof STAT_ICONS }) {
  const fg = tone === "ok" ? color.ok : tone === "bad" ? color.bad : tone === "warn" ? color.warn : tone === "info" ? color.info : color.accentStrong;
  const body = (
    <div
      style={{
        position: "relative",
        overflow: "hidden",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "flex-start",
        gap: "10px 14px",
        padding: "18px 18px 16px",
        borderRadius: radius.lg,
        background: color.surface,
        border: `1px solid ${tone === "bad" ? mix(color.bad, 45) : color.border}`,
        boxShadow: href ? "none" : shadow.card,
        height: "100%",
        boxSizing: "border-box",
      }}
    >
      {/* Soft glow in the tone's color behind the corner. */}
      <span aria-hidden="true" style={{ position: "absolute", right: -40, top: -40, width: 140, height: 140, borderRadius: "50%", background: `radial-gradient(circle, ${mix(fg, 16)}, transparent 70%)`, pointerEvents: "none" }} />
      {icon ? (
        <span aria-hidden="true" style={{ display: "grid", placeItems: "center", width: 40, height: 40, flex: "none", borderRadius: radius.md, background: mix(fg, 14), color: fg }}>
          <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d={STAT_ICONS[icon]} />
          </svg>
        </span>
      ) : null}
      {/* Drops under the icon when the tile is narrow (phones) instead of squeezing. */}
      <span style={{ ...s.stack(2), flex: "1 1 120px", minWidth: 0, position: "relative" }}>
        <span style={{ ...s.small, fontWeight: 600, fontSize: "0.84rem" }}>{label}</span>
        <span style={{ fontSize: "2rem", fontWeight: 750, letterSpacing: "-0.02em", color: tone === "bad" ? color.bad : color.ink, lineHeight: 1.1, fontVariantNumeric: "tabular-nums" }}>{value}</span>
        {detail ? <span style={{ ...s.small, fontSize: "0.82rem" }}>{detail}</span> : null}
      </span>
    </div>
  );
  return href ? <LiftCard href={href}>{body}</LiftCard> : body;
}

/* ------------------------------ Tables ------------------------------ */

export function TableWrap({ children }: { children: ReactNode }) {
  return (
    // position: relative keeps visually hidden (absolute) header labels inside the scroll area on phones.
    <div style={{ position: "relative", overflowX: "auto", ...scrollArea, WebkitOverflowScrolling: "touch" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.92rem" }}>{children}</table>
    </div>
  );
}

export const th: CSSProperties = {
  textAlign: "left",
  padding: "10px 14px",
  fontSize: "0.75rem",
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: color.muted,
  borderBottom: `1px solid ${color.border}`,
  whiteSpace: "nowrap",
  background: color.subtle,
};

export const td: CSSProperties = {
  padding: "10px 14px",
  borderBottom: `1px solid ${color.border}`,
  verticalAlign: "middle",
};

export const mono: CSSProperties = { fontFamily: font.mono, fontSize: "0.86rem", whiteSpace: "nowrap" };

export const rowLink: CSSProperties = { color: color.ink, fontWeight: 650, textDecoration: "none" };

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div style={{ ...s.stack(6), padding: "28px 18px", textAlign: "center", alignItems: "center" }}>
      <strong style={{ color: color.ink }}>{title}</strong>
      {children ? <div style={{ ...s.small, maxWidth: 520 }}>{children}</div> : null}
    </div>
  );
}

/** Label/value list for detail pages. Rows without a value are left out, so the list only shows what's known. */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  const known = items.filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== "—");
  return (
    <dl style={{ display: "grid", gridTemplateColumns: "minmax(110px, max-content) 1fr", gap: "8px 18px", margin: 0, fontSize: "0.92rem" }}>
      {known.map(([k, v]) => (
        <div key={k} style={{ display: "contents" }}>
          <dt style={{ color: color.muted, fontWeight: 600 }}>{k}</dt>
          <dd style={{ margin: 0, color: color.text, minWidth: 0, overflowWrap: "anywhere" }}>{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}
