/**
 * Overhead Zero design system · theme (the token contract) · v1
 * Source of truth: overhead-zero/design-system/modules/theme.ts. Copy to the client's src/ui/theme.ts.
 *
 * THIS IS THE ONE UI FILE A CLIENT SITE EDITS. Change the VALUES (start from a preset in
 * design-system/presets/), never the token NAMES: every other module reads these names, which is
 * what keeps dropdowns, messages, dialogs and menus on-brand without touching them.
 * Rules: design-system/specs/theme.md. Check contrast: `npm run design:contrast -- <path to this file>`
 * from the overhead-zero repo.
 *
 * All styling is inline (`style={{...}}`) built from these tokens. No CSS files, CSS modules,
 * Tailwind, CSS-in-JS libraries or <style> tags. Responsive without media queries: s.grid(),
 * flex-wrap, clamp() and bp.* (see design-system/specs/mobile.md).
 */
import type { CSSProperties } from "react";

/** Every color token a site must define. Hex (#rrggbb) except `scrim`, so contrast can be checked. */
export type ColorTokens = {
  // Neutrals
  /** Headings and the strongest text. */
  ink: string;
  /** Body text. */
  text: string;
  /** Secondary text: captions, hints, intros. AA (4.5:1) on surface AND subtle. */
  muted: string;
  /** Placeholder text and disabled glyphs. */
  faint: string;
  /** Hairlines: card edges, dividers. Decorative, no contrast minimum. */
  border: string;
  /** Edges that carry meaning: input and select borders (3:1 on `field`). */
  borderStrong: string;
  /** Page and card background. */
  surface: string;
  /** Alternate section band. */
  subtle: string;
  /** Wells, pressed states, close-button chips. */
  sunken: string;
  /** Input, select and textarea background. Usually #ffffff even on dark sites. */
  field: string;

  // Brand
  /** Dark brand band (hero, CTA, footer). */
  brand: string;
  onBrand: string;
  onBrandMuted: string;
  /** Primary action fill (buttons, the action bar's main action). */
  accent: string;
  /** Text on an accent fill. */
  onAccent: string;
  /** Accent used AS TEXT or thin marks on surface: eyebrows, selected checkmarks, focus borders. AA on surface. */
  accentStrong: string;
  /** Tinted background: highlighted option, selected row. */
  accentSoft: string;
  /** Inline links in body copy. AA on surface. */
  link: string;

  // Status: text color on its own tinted background, AA both ways.
  ok: string;
  okBg: string;
  warn: string;
  warnBg: string;
  bad: string;
  badBg: string;
  info: string;
  infoBg: string;

  /** Backdrop behind dialogs and sheets (rgba is fine here). */
  scrim: string;
};

export const color = {
  ink: "#0f172a",
  text: "#1e293b",
  muted: "#5b6b80",
  faint: "#7e8b9d",
  border: "#e2e8f0",
  borderStrong: "#7f8da1",
  surface: "#ffffff",
  subtle: "#f8fafc",
  sunken: "#eef2f7",
  field: "#ffffff",

  brand: "#0f172a",
  onBrand: "#ffffff",
  onBrandMuted: "#cbd5e1",
  accent: "#2563eb",
  onAccent: "#ffffff",
  accentStrong: "#1d4ed8",
  accentSoft: "#eff6ff",
  link: "#1d4ed8",

  ok: "#15803d",
  okBg: "#ecfdf3",
  warn: "#a15c07",
  warnBg: "#fef7e6",
  bad: "#b91c1c",
  badBg: "#fef2f2",
  info: "#1d4ed8",
  infoBg: "#eff6ff",

  scrim: "rgba(15, 23, 42, 0.55)",
} as const satisfies ColorTokens;

export const font = {
  body: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  /** Headings. Same as body unless the brand has a display face (load it with next/font). */
  display: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
  mono: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
} as const;

export const space = { xs: 4, sm: 8, md: 16, lg: 24, xl: 40, xxl: 64 } as const;

/** Corner style is part of the brand: square-ish (4/6/10) vs soft (8/12/18). Keep `pill` at 999. */
export const radius = { sm: 6, md: 10, lg: 16, pill: 999 } as const;

export const shadow = {
  card: "0 1px 2px rgba(15, 23, 42, 0.05), 0 4px 12px rgba(15, 23, 42, 0.05)",
  /** Dropdown lists, toasts, the mobile menu panel. */
  raised: "0 12px 32px rgba(15, 23, 42, 0.12), 0 2px 6px rgba(15, 23, 42, 0.08)",
  /** Dialogs and sheets. */
  overlay: "0 30px 80px rgba(2, 6, 23, 0.35), 0 8px 24px rgba(2, 6, 23, 0.2)",
} as const;

export const motion = {
  fast: "150ms ease",
  base: "250ms cubic-bezier(0.2, 0.7, 0.2, 1)",
} as const;

/** Stacking order. Use these, never ad-hoc z-indexes, so menus, bars, dialogs and toasts layer the same on every site. */
export const z = { header: 50, actionBar: 60, menu: 70, overlay: 900, dropdown: 950, toast: 1000 } as const;

/** Minimum touch target (px). Every tappable thing is at least this tall. */
export const tap = 44;

/**
 * The two standard breakpoints (px). Below `nav` the header collapses to the menu button and the
 * mobile action bar appears; at or below `phone` dropdowns open as bottom sheets.
 */
export const breakpoint = { phone: 640, nav: 960 } as const;

/**
 * Viewport switches without media queries. Use as `maxWidth`/`maxHeight` together with
 * `overflow: hidden` (or use <ShowAbove>/<ShowBelow> from components.tsx): the value is 0 on one
 * side of the breakpoint and effectively unlimited on the other. Pure CSS, so server HTML is
 * already right for every screen: no layout jump after hydration.
 */
export const bp = {
  showAbove: (px: number) => `max(0px, calc((100vw - ${px}px) * 9999))`,
  showBelow: (px: number) => `max(0px, calc((${px}px - 100vw) * 9999))`,
} as const;

/** A token at reduced strength, for tinted borders and rings: mix(color.ok, 35). */
export const mix = (c: string, percent: number) => `color-mix(in srgb, ${c} ${percent}%, transparent)`;

/** Focus/open ring for inputs, selects and buttons. */
export const ring = (c: string = color.accentStrong) => `0 0 0 3px ${mix(c, 28)}`;

/** Reusable style objects. Spread and override: style={{ ...s.h2, color: color.onBrand }} */
export const s = {
  /** Fluid type scale. */
  h1: { fontFamily: font.display, fontSize: "clamp(2rem, 5vw, 3.25rem)", lineHeight: 1.1, fontWeight: 800, letterSpacing: "-0.02em", color: color.ink, margin: 0 },
  h2: { fontFamily: font.display, fontSize: "clamp(1.5rem, 3.5vw, 2.25rem)", lineHeight: 1.2, fontWeight: 750, letterSpacing: "-0.01em", color: color.ink, margin: 0 },
  h3: { fontFamily: font.display, fontSize: "1.15rem", lineHeight: 1.3, fontWeight: 700, color: color.ink, margin: 0 },
  lead: { fontSize: "clamp(1.05rem, 2vw, 1.25rem)", lineHeight: 1.6, color: color.muted, margin: 0 },
  body: { fontSize: "1rem", lineHeight: 1.65, color: color.text, margin: 0 },
  small: { fontSize: "0.875rem", lineHeight: 1.5, color: color.muted, margin: 0 },
  eyebrow: {
    fontSize: "0.8rem",
    fontWeight: 700,
    letterSpacing: "0.08em",
    textTransform: "uppercase",
    color: color.accentStrong,
    margin: 0,
  },
  link: { color: color.link, textDecoration: "underline", textUnderlineOffset: 3 },
  /** Visually hidden but read by screen readers. */
  srOnly: { position: "absolute", width: 1, height: 1, padding: 0, margin: -1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0 },

  /** Vertical stack with a gap. */
  stack: (gap: number = space.md): CSSProperties => ({ display: "flex", flexDirection: "column", gap }),
  /** Horizontal row that wraps on narrow screens. */
  row: (gap: number = space.md): CSSProperties => ({ display: "flex", flexWrap: "wrap", alignItems: "center", gap }),
  /** Row with the ends pushed apart; wraps on narrow screens. */
  between: (gap: number = space.md): CSSProperties => ({ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap }),
  /** Responsive grid: as many `min`px columns as fit, one column on phones. */
  grid: (min = 260, gap: number = space.lg): CSSProperties => ({
    display: "grid",
    gridTemplateColumns: `repeat(auto-fit, minmax(min(${min}px, 100%), 1fr))`,
    gap,
  }),
} satisfies Record<string, CSSProperties | ((...args: never[]) => CSSProperties)>;
