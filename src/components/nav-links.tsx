"use client";

import { usePathname } from "next/navigation";
import { HoverLink } from "./interactive";
import { currentSection, onPage, SECTIONS, SETTINGS_HREF } from "./nav-sections";
import { color, radius, s, space } from "@/ui/theme";

/** Desktop nav: one link per section (to its first page), the current one marked. */
export function NavLinks() {
  const pathname = usePathname();
  const here = currentSection(pathname);
  return (
    <nav aria-label="Main" style={{ ...s.row(space.xs), flexWrap: "nowrap", padding: 4 }}>
      {SECTIONS.map((section) => {
        const active = section === here;
        const first = section.pages[0]!;
        return (
          <HoverLink
            key={section.label}
            href={first.href}
            aria-current={pathname === first.href ? "page" : undefined}
            style={{
              display: "inline-flex",
              alignItems: "center",
              minHeight: 40,
              padding: "0 14px",
              borderRadius: radius.pill,
              color: active ? color.accentStrong : color.text,
              background: active ? color.accentSoft : "transparent",
              textDecoration: "none",
              fontWeight: active ? 700 : 550,
              whiteSpace: "nowrap",
            }}
            hoverStyle={active ? { background: color.accentSoft } : { background: color.sunken, color: color.ink }}
          >
            {section.label}
          </HoverLink>
        );
      })}
    </nav>
  );
}

/** The pages of the current section, as tabs under the header. Nothing for one-page sections and Settings. */
export function SectionTabs() {
  const pathname = usePathname();
  const section = currentSection(pathname);
  if (!section || section.pages.length < 2) return null;
  return (
    // Same width and padding as the header row, so the tabs line up under the brand. The -1px margin
    // puts the active underline on the header's bottom border.
    <nav aria-label={section.label} style={{ display: "flex", gap: space.xs, overflowX: "auto", scrollbarWidth: "none", maxWidth: 1440, margin: "0 auto -1px", padding: "0 clamp(12px, calc(4vw - 8px), 24px)", boxSizing: "border-box" }}>
      {section.pages.map((page) => {
        const active = onPage(page.href, pathname);
        return (
          <HoverLink
            key={page.href}
            href={page.href}
            aria-current={pathname === page.href ? "page" : undefined}
            style={{
              display: "inline-flex",
              alignItems: "center",
              minHeight: 40,
              padding: "0 12px",
              borderBottom: `2px solid ${active ? color.accentStrong : "transparent"}`,
              color: active ? color.ink : color.muted,
              fontWeight: active ? 650 : 550,
              fontSize: "0.92rem",
              textDecoration: "none",
              whiteSpace: "nowrap",
            }}
            hoverStyle={active ? {} : { color: color.ink, borderBottomColor: color.borderStrong }}
          >
            {page.label}
          </HoverLink>
        );
      })}
    </nav>
  );
}

const GEAR =
  "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z";

/** Settings as a gear button beside the theme switcher. */
export function SettingsLink() {
  const pathname = usePathname();
  const active = onPage(SETTINGS_HREF, pathname);
  return (
    <HoverLink
      href={SETTINGS_HREF}
      aria-current={pathname === SETTINGS_HREF ? "page" : undefined}
      style={{
        display: "grid",
        placeItems: "center",
        width: 40,
        height: 40,
        flex: "none",
        borderRadius: radius.pill,
        border: `1px solid ${active ? color.accentStrong : color.border}`,
        background: active ? color.accentSoft : "transparent",
        color: active ? color.accentStrong : color.muted,
      }}
      hoverStyle={active ? {} : { background: color.sunken, color: color.ink, borderColor: color.borderStrong }}
    >
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" role="img" aria-label="Settings">
        <title>Settings</title>
        <path d={GEAR} />
      </svg>
    </HoverLink>
  );
}
