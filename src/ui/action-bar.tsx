"use client";

/**
 * Overhead Zero design system · action-bar (thumb-reach quick actions on phones) · v1
 * Source of truth: overhead-zero/design-system/modules/action-bar.tsx. Copy verbatim to src/ui/action-bar.tsx.
 *
 * Fixed bottom bar with the 2–3 things a phone visitor came for (Call, Directions, Book / Menu).
 * Shown below `breakpoint.nav` with pure CSS (no JS media query, so no layout jump), slides in once
 * the visitor scrolls past the hero's own buttons, respects the iPhone home indicator, and leaves a
 * spacer so it never covers the end of the footer. Spec: design-system/specs/mobile.md.
 *
 *   // app/layout.tsx, after <SiteFooter />:
 *   <MobileActionBar actions={[
 *     { href: "/contact", label: "Get a quote", icon: "mail", primary: true, event: "cta_action_bar" },
 *     { href: `tel:${site.phone.tel}`, label: "Call", icon: "phone" },
 *     { href: site.mapsUrl, label: "Directions", icon: "mapPin" },
 *   ]} />
 */
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./icon";
import { bp, breakpoint, color, mix, radius, shadow, z } from "./theme";

/** Space the bar takes (px, without the safe area). ./toast lifts toasts by this much on small screens. */
export const ACTION_BAR_SPACE = 76;

export type QuickAction = {
  href: string;
  label: string;
  icon: IconName;
  /** One action may be primary (accent fill). */
  primary?: boolean;
  /** data-oz-event for tracking; tel: and maps links are counted automatically by the OZ tracker. */
  event?: string;
};

export function MobileActionBar({
  actions,
  status,
  revealAfter = 0.5,
}: {
  actions: readonly QuickAction[];
  /** One short line above the buttons, e.g. <OpenStatus />. */
  status?: ReactNode;
  /** Show once scrolled this many viewport heights (0 = always visible). */
  revealAfter?: number;
}) {
  const [visible, setVisible] = useState(revealAfter === 0);

  useEffect(() => {
    if (revealAfter === 0) return;
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setVisible(window.scrollY > window.innerHeight * revealAfter));
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
    };
  }, [revealAfter]);

  // Outer wrappers carry the CSS breakpoint switch; padding lives inside so nothing leaks on desktop.
  const hideAboveNav = { maxHeight: bp.showBelow(breakpoint.nav), overflow: "hidden" } as const;

  return (
    <>
      {/* Spacer: lets the page scroll far enough that the bar never hides the footer's last line. */}
      <div aria-hidden="true" style={{ ...hideAboveNav, height: `calc(${ACTION_BAR_SPACE + (status ? 20 : 0)}px + env(safe-area-inset-bottom, 0px))`, background: "transparent" }} />
      <div style={{ ...hideAboveNav, position: "fixed", left: 0, right: 0, bottom: 0, zIndex: z.actionBar }}>
        <nav
          aria-label="Quick actions"
          // Off-screen bar must not be reachable by Tab.
          inert={!visible}
          style={{
            padding: "8px 10px calc(8px + env(safe-area-inset-bottom, 0px))",
            background: color.surface,
            borderTop: `1px solid ${color.border}`,
            boxShadow: shadow.raised,
            transform: visible ? "translateY(0)" : "translateY(110%)",
            transition: "transform 260ms cubic-bezier(0.2, 0.7, 0.2, 1)",
          }}
        >
          {status ? <div style={{ textAlign: "center", fontSize: "0.78rem", fontWeight: 600, paddingBottom: 6, minHeight: 14 }}>{status}</div> : null}
          <div style={{ display: "flex", gap: 8 }}>
            {actions.map((a) => (
              <Action key={a.href} action={a} />
            ))}
          </div>
        </nav>
      </div>
    </>
  );
}

function Action({ action }: { action: QuickAction }) {
  const style = {
    flex: 1,
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
    minHeight: 52,
    padding: "4px 6px",
    boxSizing: "border-box",
    borderRadius: radius.md,
    textDecoration: "none",
    fontSize: "0.8rem",
    fontWeight: 700,
    lineHeight: 1.1,
    textAlign: "center",
    color: action.primary ? color.onAccent : color.ink,
    background: action.primary ? color.accent : mix(color.ink, 4),
    WebkitTapHighlightColor: "transparent",
  } as const;
  const body = (
    <>
      <Icon name={action.icon} size={20} />
      <span style={{ maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{action.label}</span>
    </>
  );
  if (action.href.startsWith("/")) {
    return (
      <Link href={action.href} data-oz-event={action.event} style={style}>
        {body}
      </Link>
    );
  }
  const external = action.href.startsWith("http");
  return (
    <a href={action.href} data-oz-event={action.event} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : null)} style={style}>
      {body}
    </a>
  );
}
