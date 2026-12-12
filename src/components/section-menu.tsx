"use client";

/**
 * The small-screen menu, grouped by section (the design system's MobileNav takes a flat list). Same
 * behavior: drops from the top, closes on a link tap, Escape, the scrim, or growing past the breakpoint.
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState, type ReactNode } from "react";
import { Icon } from "@/ui/icon";
import { Overlay } from "@/ui/overlay";
import { breakpoint, color, radius, s, space, tap } from "@/ui/theme";
import { onPage, SECTIONS, SETTINGS_HREF } from "./nav-sections";
import { scrollArea } from "./scroll";

export function SectionMenu({ brand }: { brand: ReactNode }) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const titleId = useId();
  const close = () => setOpen(false);

  useEffect(() => {
    if (!open) return;
    const mql = window.matchMedia(`(min-width: ${breakpoint.nav}px)`);
    const onChange = () => mql.matches && setOpen(false);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [open]);

  const row = (href: string, label: string) => {
    const active = onPage(href, pathname);
    return (
      <li key={href} style={{ borderBottom: `1px solid ${color.border}` }}>
        <Link
          href={href}
          onClick={close}
          aria-current={pathname === href ? "page" : undefined}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            minHeight: 52,
            fontSize: "1.05rem",
            fontWeight: active ? 700 : 550,
            color: active ? color.accentStrong : color.ink,
            textDecoration: "none",
            WebkitTapHighlightColor: "transparent",
          }}
        >
          {label}
          <Icon name="chevronRight" size={18} style={{ color: active ? color.accentStrong : color.faint }} />
        </Link>
      </li>
    );
  };

  return (
    <>
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Open menu"
        onClick={() => setOpen(true)}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          width: tap,
          height: tap,
          borderRadius: radius.pill,
          border: `1px solid ${color.border}`,
          background: color.surface,
          color: color.ink,
          cursor: "pointer",
          outlineOffset: -3,
          outlineColor: color.accentStrong,
          WebkitTapHighlightColor: "transparent",
        }}
      >
        <Icon name="menu" size={22} />
      </button>

      {open ? (
        <Overlay placement="top" onClose={close} labelledBy={titleId}>
          <div style={{ ...s.between(space.md), flexWrap: "nowrap", padding: "10px 12px 10px clamp(20px, 4vw, 32px)", minHeight: 64, boxSizing: "border-box" }}>
            <div id={titleId} style={{ minWidth: 0 }}>
              {brand}
            </div>
            <button
              type="button"
              onClick={close}
              aria-label="Close menu"
              style={{ flex: "none", display: "grid", placeItems: "center", width: tap, height: tap, borderRadius: radius.pill, border: "none", background: color.sunken, color: color.ink, cursor: "pointer" }}
            >
              <Icon name="close" size={20} />
            </button>
          </div>

          <nav aria-label="Main" style={{ overflowY: "auto", ...scrollArea, overscrollBehavior: "contain", padding: "4px clamp(20px, 4vw, 32px) 20px" }}>
            {SECTIONS.map((section) =>
              section.pages.length === 1 ? (
                <ul key={section.label} style={{ listStyle: "none", margin: 0, padding: 0 }}>
                  {row(section.pages[0]!.href, section.label)}
                </ul>
              ) : (
                <div key={section.label} style={{ marginTop: space.md }}>
                  <h2 style={{ margin: 0, fontSize: "0.74rem", fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase", color: color.muted }}>{section.label}</h2>
                  <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>{section.pages.map((p) => row(p.href, p.label))}</ul>
                </div>
              ),
            )}
            <ul style={{ listStyle: "none", margin: `${space.md}px 0 0`, padding: 0 }}>{row(SETTINGS_HREF, "Settings")}</ul>
          </nav>
        </Overlay>
      ) : null}
    </>
  );
}
