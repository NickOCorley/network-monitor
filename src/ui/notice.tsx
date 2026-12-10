/**
 * Overhead Zero design system · notice (inline messages) · v1
 * Source of truth: overhead-zero/design-system/modules/notice.tsx. Copy verbatim to src/ui/notice.tsx.
 *
 * Every message a visitor reads on the page (form errors, "message sent", closures, storm alerts)
 * is one of these, colored only by theme status tokens. Spec: design-system/specs/messages.md.
 * Server-component safe. Transient pop-up messages: ./toast. Questions that need an answer: ./dialog.
 */
import type { CSSProperties, ReactNode } from "react";
import { Icon, type IconName } from "./icon";
import { color, mix, radius, s, space } from "./theme";

export type Tone = "info" | "ok" | "warn" | "bad";

export const tones: Record<Tone, { fg: string; bg: string; icon: IconName }> = {
  info: { fg: color.info, bg: color.infoBg, icon: "info" },
  ok: { fg: color.ok, bg: color.okBg, icon: "checkCircle" },
  warn: { fg: color.warn, bg: color.warnBg, icon: "alert" },
  bad: { fg: color.bad, bg: color.badBg, icon: "xCircle" },
};

/**
 * Inline banner. `bad`/`warn` are announced immediately (role="alert"); `info`/`ok` politely.
 * Put form-level errors at the TOP of the form, above the first field.
 */
export function Notice({
  tone = "info",
  title,
  children,
  action,
  style,
}: {
  tone?: Tone;
  title?: ReactNode;
  children?: ReactNode;
  /** A link or small button on the right ("Call us", "Try again"). */
  action?: ReactNode;
  style?: CSSProperties;
}) {
  const t = tones[tone];
  return (
    <div
      role={tone === "bad" || tone === "warn" ? "alert" : "status"}
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 12,
        padding: "12px 16px",
        borderRadius: radius.md,
        background: t.bg,
        border: `1px solid ${mix(t.fg, 30)}`,
        color: t.fg,
        boxSizing: "border-box",
        ...style,
      }}
    >
      <Icon name={t.icon} size={20} style={{ marginTop: 1 }} />
      <div style={{ ...s.stack(2), flex: 1, minWidth: 0, fontSize: "0.95rem", lineHeight: 1.5 }}>
        {title ? <strong style={{ fontWeight: 700 }}>{title}</strong> : null}
        {children ? <div style={{ color: color.text }}>{children}</div> : null}
      </div>
      {action ? <div style={{ flex: "none", alignSelf: "center" }}>{action}</div> : null}
    </div>
  );
}

/**
 * What replaces a form after it succeeds: a clear confirmation, what happens next, and a fallback
 * contact. Never just "Success".
 */
export function FormSuccess({ title, children, style }: { title: ReactNode; children?: ReactNode; style?: CSSProperties }) {
  return (
    <div
      role="status"
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: space.md,
        padding: "clamp(20px, 3vw, 28px)",
        borderRadius: radius.lg,
        background: color.okBg,
        border: `1px solid ${mix(color.ok, 30)}`,
        boxSizing: "border-box",
        ...style,
      }}
    >
      <span style={{ flex: "none", display: "grid", placeItems: "center", width: 40, height: 40, borderRadius: radius.pill, background: color.ok, color: color.okBg }}>
        <Icon name="check" size={22} stroke={3} />
      </span>
      <div style={{ ...s.stack(6), minWidth: 0 }}>
        <strong style={{ ...s.h3, color: color.ok }}>{title}</strong>
        {children ? <div style={s.body}>{children}</div> : null}
      </div>
    </div>
  );
}
