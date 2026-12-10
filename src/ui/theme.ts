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

/**
 * Light and dark palettes. Hex, so contrast can be checked per mode (every text pair is AA in both).
 * `color` below is what components use: each token is `light-dark(<light>, <dark>)`, which the
 * browser resolves from the page's `color-scheme` (set on <html> from the theme switcher). Pure
 * inline CSS: no stylesheet or media query, and the server HTML is already right for either mode.
 */
export const light = {
  ink: "#0b1020",
  text: "#1f2937",
  muted: "#5b6478",
  faint: "#8a93a6",
  border: "#e6e8f0",
  borderStrong: "#8891a7",
  surface: "#ffffff",
  subtle: "#f6f7fb",
  sunken: "#eef0f6",
  field: "#ffffff",

  brand: "#0b1020",
  onBrand: "#ffffff",
  onBrandMuted: "#c7cbe0",
  accent: "#4f46e5",
  onAccent: "#ffffff",
  accentStrong: "#4338ca",
  accentSoft: "#eef0ff",
  link: "#4338ca",

  ok: "#0f7b3d",
  okBg: "#e9f9ef",
  warn: "#9a5b00",
  warnBg: "#fff6e0",
  bad: "#c0262d",
  badBg: "#fdeeee",
  info: "#3346c9",
  infoBg: "#eef0ff",

  scrim: "rgba(11, 16, 32, 0.5)",
} as const satisfies ColorTokens;

export const dark = {
  ink: "#f3f5fb",
  text: "#d6dbe7",
  muted: "#9aa3b8",
  faint: "#6b7489",
  border: "#232a3b",
  borderStrong: "#6b7489",
  surface: "#121826",
  subtle: "#0b0f1a",
  sunken: "#1a2131",
  field: "#0e1422",

  brand: "#070a12",
  onBrand: "#ffffff",
  onBrandMuted: "#b6bdd2",
  accent: "#5b5cf0",
  onAccent: "#ffffff",
  accentStrong: "#a5b4fc",
  accentSoft: "#1e2250",
  link: "#a5b4fc",

  ok: "#4ade80",
  okBg: "#0d2a1a",
  warn: "#fbbf24",
  warnBg: "#2b2108",
  bad: "#e5484d",
  badBg: "#2a1013",
  info: "#93a5fd",
  infoBg: "#1a2048",

  scrim: "rgba(2, 4, 10, 0.72)",
} as const satisfies ColorTokens;

/** A value per mode, resolved by the browser from `color-scheme`. */
export const ld = (lightValue: string, darkValue: string) => `light-dark(${lightValue}, ${darkValue})`;

export const color = Object.fromEntries((Object.keys(light) as (keyof ColorTokens)[]).map((k) => [k, ld(light[k], dark[k])])) as Record<keyof ColorTokens, string>;

/** `color-scheme` for <html>: follow the system, or a person's choice from the theme switcher. */
export type ThemeChoice = "system" | "light" | "dark";
export const colorScheme: Record<ThemeChoice, string> = { system: "light dark", light: "light", dark: "dark" };
export const THEME_COOKIE = "nm-theme";

/** Brand gradient (primary buttons, the logo tile) and the page backdrop glow. */
export const gradient = {
  accent: `linear-gradient(135deg, ${ld("#4f46e5", "#5b5cf0")} 0%, ${ld("#7c3aed", "#7c4dff")} 100%)`,
  page: `radial-gradient(1100px 520px at 8% -12%, ${ld("rgba(99, 102, 241, 0.13)", "rgba(99, 102, 241, 0.16)")}, transparent 70%), radial-gradient(900px 480px at 100% -8%, ${ld("rgba(168, 85, 247, 0.09)", "rgba(168, 85, 247, 0.12)")}, transparent 70%)`,
} as const;

export const font = {
  body: '"Inter", "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif',
  /** Headings. */
  display: '"Inter", "Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif',
  mono: 'ui-monospace, "Cascadia Code", SFMono-Regular, Menlo, Consolas, monospace',
} as const;

export const space = { xs: 4, sm: 8, md: 16, lg: 24, xl: 40, xxl: 64 } as const;

/** Corner style is part of the brand: square-ish (4/6/10) vs soft (8/12/18). Keep `pill` at 999. */
export const radius = { sm: 8, md: 12, lg: 18, pill: 999 } as const;

export const shadow = {
  card: `0 1px 2px ${ld("rgba(16, 24, 40, 0.04)", "rgba(0, 0, 0, 0.35)")}, 0 2px 8px ${ld("rgba(16, 24, 40, 0.05)", "rgba(0, 0, 0, 0.25)")}`,
  /** Dropdown lists, toasts, the mobile menu panel. */
  raised: `0 14px 36px ${ld("rgba(16, 24, 40, 0.12)", "rgba(0, 0, 0, 0.5)")}, 0 3px 8px ${ld("rgba(16, 24, 40, 0.06)", "rgba(0, 0, 0, 0.35)")}`,
  /** Dialogs and sheets. */
  overlay: `0 30px 80px ${ld("rgba(2, 6, 23, 0.3)", "rgba(0, 0, 0, 0.6)")}, 0 8px 24px ${ld("rgba(2, 6, 23, 0.18)", "rgba(0, 0, 0, 0.45)")}`,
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
