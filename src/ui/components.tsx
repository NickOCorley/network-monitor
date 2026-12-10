/**
 * Overhead Zero design system · components (layout + UI primitives) · v1
 * Source of truth: overhead-zero/design-system/modules/components.tsx. Copy verbatim to src/ui/components.tsx.
 *
 * Server components: no client JS. Inline styles only, built from ./theme. Every primitive takes a
 * `style` prop that is spread last, so callers can override. Spec: design-system/specs/layout.md.
 */
import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";
import { bp, color, mix, radius, s, shadow, space, tap } from "./theme";

/* ------------------------------------------------------------------ */
/* Layout                                                               */
/* ------------------------------------------------------------------ */

/** Centered, padded content column: 1160px, or 760px with `narrow` (long-form text, forms). */
export function Container({ children, narrow = false, style }: { children: ReactNode; narrow?: boolean; style?: CSSProperties }) {
  return (
    <div
      style={{
        width: "100%",
        maxWidth: narrow ? 760 : 1160,
        margin: "0 auto",
        padding: "0 clamp(20px, 4vw, 32px)",
        boxSizing: "border-box",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

const sectionTones = {
  default: { background: color.surface, color: color.text },
  subtle: { background: color.subtle, color: color.text },
  brand: { background: color.brand, color: color.onBrand },
} as const satisfies Record<string, CSSProperties>;

export type SectionTone = keyof typeof sectionTones;

/** Full-width band with fluid vertical padding and an optional heading block. Every page is a stack of these. */
export function Section({
  children,
  eyebrow,
  title,
  intro,
  tone = "default",
  narrow,
  id,
  style,
}: {
  children?: ReactNode;
  eyebrow?: string;
  title?: ReactNode;
  intro?: ReactNode;
  tone?: SectionTone;
  narrow?: boolean;
  id?: string;
  style?: CSSProperties;
}) {
  const onBrand = tone === "brand";
  return (
    <section
      id={id}
      style={{
        ...sectionTones[tone],
        paddingTop: "clamp(48px, 8vw, 96px)",
        paddingBottom: "clamp(48px, 8vw, 96px)",
        // In-page links (#services) land below the sticky header, not under it.
        scrollMarginTop: 80,
        ...style,
      }}
    >
      <Container narrow={narrow} style={s.stack(space.xl)}>
        {eyebrow || title || intro ? (
          <header style={{ ...s.stack(space.sm), maxWidth: 720 }}>
            {eyebrow ? <p style={{ ...s.eyebrow, color: onBrand ? color.onBrandMuted : color.accentStrong }}>{eyebrow}</p> : null}
            {title ? <h2 style={{ ...s.h2, color: onBrand ? color.onBrand : color.ink }}>{title}</h2> : null}
            {intro ? <p style={{ ...s.lead, color: onBrand ? color.onBrandMuted : color.muted }}>{intro}</p> : null}
          </header>
        ) : null}
        {children}
      </Container>
    </section>
  );
}

/** Bordered surface for grouped content. */
export function Card({ children, style }: { children: ReactNode; style?: CSSProperties }) {
  return (
    <div
      style={{
        ...s.stack(space.sm),
        padding: "clamp(20px, 3vw, 28px)",
        background: color.surface,
        borderWidth: 1,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius.lg,
        boxShadow: shadow.card,
        minWidth: 0,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/**
 * Render children only above / below a viewport width, with pure CSS (no media queries, no JS),
 * so server HTML is right on every screen. Default breakpoint: theme `breakpoint.nav`.
 * Note: the wrapper clips overflow, so keep focus rings inside it (padding) if it holds controls.
 */
export function ShowAbove({ px, children, style }: { px: number; children: ReactNode; style?: CSSProperties }) {
  return <div style={{ maxWidth: bp.showAbove(px), maxHeight: bp.showAbove(px), overflow: "hidden", ...style }}>{children}</div>;
}

export function ShowBelow({ px, children, style }: { px: number; children: ReactNode; style?: CSSProperties }) {
  return <div style={{ maxWidth: bp.showBelow(px), maxHeight: bp.showBelow(px), overflow: "hidden", ...style }}>{children}</div>;
}

/* ------------------------------------------------------------------ */
/* Buttons                                                              */
/* ------------------------------------------------------------------ */

const buttonBase: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: space.sm,
  minHeight: tap,
  padding: "10px 22px",
  boxSizing: "border-box",
  borderRadius: radius.pill,
  fontSize: "1rem",
  fontWeight: 650,
  fontFamily: "inherit",
  lineHeight: 1.2,
  textAlign: "center",
  textDecoration: "none",
  cursor: "pointer",
  borderWidth: 2,
  borderStyle: "solid",
  borderColor: "transparent",
  WebkitTapHighlightColor: "transparent",
};

const buttonVariants = {
  primary: { background: color.accent, color: color.onAccent, borderColor: color.accent },
  secondary: { background: "transparent", color: color.ink, borderColor: color.borderStrong },
  /** On brand-colored bands. */
  inverse: { background: color.onBrand, color: color.brand, borderColor: color.onBrand },
  /** Low-emphasis: Cancel, "Clear all". */
  ghost: { background: "transparent", color: color.text, borderColor: "transparent" },
  danger: { background: color.bad, color: "#ffffff", borderColor: color.bad },
} as const satisfies Record<string, CSSProperties>;

export type ButtonVariant = keyof typeof buttonVariants;

/** The button look as a style object, for elements that aren't <Button> (dialog footers, menu CTAs). */
export function buttonStyle(variant: ButtonVariant = "primary", extra?: CSSProperties): CSSProperties {
  return { ...buttonBase, ...buttonVariants[variant], ...extra };
}

type ButtonProps = {
  children: ReactNode;
  variant?: ButtonVariant;
  /** Stretch to the container width (phones, sheets, the mobile menu). */
  block?: boolean;
  /**
   * Tracked click, rendered as data-oz-event. Use `cta_<placement>` for primary CTAs. Inert until the
   * site is wired to Overhead Zero monitoring (docs/client-integration/README.md), so always set it.
   */
  event?: string;
  style?: CSSProperties;
  "aria-label"?: string;
} & (
  | { href: string; type?: never; disabled?: never; onClick?: never }
  | { href?: never; type?: "button" | "submit"; disabled?: boolean; onClick?: () => void }
);

/** Link-styled-as-button when `href` is set (internal → next/link), otherwise a real <button>. */
export function Button({ children, variant = "primary", block, event, style, "aria-label": ariaLabel, ...rest }: ButtonProps) {
  const css: CSSProperties = { ...buttonBase, ...buttonVariants[variant], ...(block ? { display: "flex", width: "100%" } : null), ...style };
  if (rest.href !== undefined) {
    const href = rest.href;
    return href.startsWith("/") ? (
      <Link href={href} data-oz-event={event} aria-label={ariaLabel} style={css}>
        {children}
      </Link>
    ) : (
      <a href={href} data-oz-event={event} aria-label={ariaLabel} style={css}>
        {children}
      </a>
    );
  }
  return (
    <button
      type={rest.type ?? "button"}
      disabled={rest.disabled}
      onClick={rest.onClick}
      data-oz-event={event}
      aria-label={ariaLabel}
      style={{ ...css, ...(rest.disabled ? { opacity: 0.6, cursor: "not-allowed" } : null) }}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Small pieces                                                         */
/* ------------------------------------------------------------------ */

const badgeTones = {
  neutral: { background: color.sunken, color: color.text },
  accent: { background: color.accentSoft, color: color.accentStrong },
  ok: { background: color.okBg, color: color.ok },
  warn: { background: color.warnBg, color: color.warn },
  bad: { background: color.badBg, color: color.bad },
} as const satisfies Record<string, CSSProperties>;

/** Small label chip: "New", "Most popular", "Open now". */
export function Badge({ tone = "neutral", children, style }: { tone?: keyof typeof badgeTones; children: ReactNode; style?: CSSProperties }) {
  const t = badgeTones[tone];
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        padding: "3px 10px",
        borderRadius: radius.pill,
        border: `1px solid ${mix(t.color, 25)}`,
        fontSize: "0.8rem",
        fontWeight: 650,
        lineHeight: 1.4,
        whiteSpace: "nowrap",
        ...t,
        ...style,
      }}
    >
      {children}
    </span>
  );
}

/** Long-form text block for /privacy, /terms and similar pages. */
export function Prose({ children }: { children: ReactNode }) {
  return <div style={{ ...s.stack(space.md), ...s.body, overflowWrap: "break-word" }}>{children}</div>;
}

export function ProseHeading({ children }: { children: ReactNode }) {
  return <h2 style={{ ...s.h3, fontSize: "1.25rem", marginTop: space.md }}>{children}</h2>;
}
