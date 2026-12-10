"use client";

/**
 * Overhead Zero design system · mobile-nav (menu button + menu panel) · v1
 * Source of truth: overhead-zero/design-system/modules/mobile-nav.tsx. Copy verbatim to src/ui/mobile-nav.tsx.
 *
 * The standard small-screen menu (spec: design-system/specs/mobile.md). Below `breakpoint.nav` the
 * header shows the brand, an optional call button and this menu button; the panel drops from the
 * top with big rows, the current page marked, and full-width CTAs at the bottom. It closes on link
 * tap, Escape, scrim tap, and when the window grows past the breakpoint.
 *
 *   // in the site's header (server component):
 *   <ShowAbove px={breakpoint.nav}>…desktop links + CTA…</ShowAbove>
 *   <ShowBelow px={breakpoint.nav}>
 *     <MobileNav brand={<Logo />} items={nav} phone={site.phone} cta={{ href: "/contact", label: "Get a quote" }} />
 *   </ShowBelow>
 */
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState, type ReactNode } from "react";
import { buttonStyle } from "./components";
import { Icon } from "./icon";
import { Overlay } from "./overlay";
import { breakpoint, color, radius, s, space, tap } from "./theme";

export type NavItem = { href: string; label: string };

/** Current-page test shared by desktop and mobile nav. */
export function isActive(href: string, pathname: string) {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

export function MobileNav({
  brand,
  items,
  cta,
  phone,
}: {
  /** Logo/name shown at the top of the open panel (usually the same as the header's). */
  brand: ReactNode;
  items: readonly NavItem[];
  /** Main call to action, full width at the bottom of the panel. */
  cta?: { href: string; label: string; event?: string };
  /** Adds a "Call (502) 555-0123" button. `tel` in E.164 (+15025550123). */
  phone?: { display: string; tel: string };
}) {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const titleId = useId();
  const close = () => setOpen(false);

  // Rotating a phone to landscape / resizing a window past the breakpoint closes the menu.
  useEffect(() => {
    if (!open) return;
    const mql = window.matchMedia(`(min-width: ${breakpoint.nav}px)`);
    const onChange = () => mql.matches && setOpen(false);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [open]);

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
          // The ShowBelow wrapper clips overflow: keep the focus ring inside the button.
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

          <nav aria-label="Main" style={{ overflowY: "auto", overscrollBehavior: "contain", padding: "4px clamp(20px, 4vw, 32px) 20px" }}>
            <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
              {items.map((item) => {
                const active = isActive(item.href, pathname);
                return (
                  <li key={item.href} style={{ borderBottom: `1px solid ${color.border}` }}>
                    <Link
                      href={item.href}
                      onClick={close}
                      aria-current={active ? "page" : undefined}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        minHeight: 56,
                        fontSize: "1.1rem",
                        fontWeight: active ? 700 : 550,
                        color: active ? color.accentStrong : color.ink,
                        textDecoration: "none",
                        WebkitTapHighlightColor: "transparent",
                      }}
                    >
                      {item.label}
                      <Icon name="chevronRight" size={18} style={{ color: active ? color.accentStrong : color.faint }} />
                    </Link>
                  </li>
                );
              })}
            </ul>

            {cta || phone ? (
              <div style={{ ...s.stack(10), marginTop: space.lg }}>
                {cta ? (
                  <Link href={cta.href} onClick={close} data-oz-event={cta.event ?? "cta_mobile_menu"} style={buttonStyle("primary", { width: "100%", minHeight: 52, fontSize: "1.05rem" })}>
                    {cta.label}
                  </Link>
                ) : null}
                {phone ? (
                  <a href={`tel:${phone.tel}`} style={buttonStyle("secondary", { width: "100%", minHeight: 52 })}>
                    <Icon name="phone" size={18} />
                    Call {phone.display}
                  </a>
                ) : null}
              </div>
            ) : null}
          </nav>
        </Overlay>
      ) : null}
    </>
  );
}
