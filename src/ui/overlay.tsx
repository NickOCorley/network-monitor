"use client";

/**
 * Overhead Zero design system · overlay (scrim + panel layer) · v1
 * Source of truth: overhead-zero/design-system/modules/overlay.tsx. Copy verbatim to src/ui/overlay.tsx.
 *
 * The one layer every dialog and bottom sheet sits on, so they all behave the same: portal to
 * <body>, themed scrim, page scroll locked, Escape and scrim-tap close, focus moved in, trapped,
 * and returned to whatever opened it. Used by ./dialog and ./select (phone sheet).
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { color, radius, shadow, z } from "./theme";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]):not([tabindex="-1"]), select:not([disabled]):not([tabindex="-1"]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Open overlays, innermost last: only the top one answers Escape and Tab. */
const stack: object[] = [];

let locks = 0;
let saved: { body: string; html: string } | null = null;

/** Lock page scroll while any overlay is open (ref-counted, so nested overlays are fine). */
function lockScroll() {
  if (locks++ === 0) {
    saved = { body: document.body.style.overflow, html: document.documentElement.style.overflow };
    document.body.style.overflow = "hidden";
    document.documentElement.style.overflow = "hidden";
  }
  return () => {
    if (--locks === 0 && saved) {
      document.body.style.overflow = saved.body;
      document.documentElement.style.overflow = saved.html;
      saved = null;
    }
  };
}

export type Placement = "center" | "bottom" | "top";

const enter: Record<Placement, Keyframe[]> = {
  center: [{ opacity: 0, transform: "translateY(8px) scale(0.98)" }, { opacity: 1, transform: "none" }],
  bottom: [{ transform: "translateY(100%)" }, { transform: "translateY(0)" }],
  top: [{ transform: "translateY(-100%)" }, { transform: "translateY(0)" }],
};

const panelByPlacement = (width: number): Record<Placement, CSSProperties> => ({
  center: { maxWidth: width, maxHeight: "calc(100dvh - 32px)", borderRadius: radius.lg },
  bottom: { maxWidth: 640, maxHeight: "min(85dvh, 640px)", borderRadius: `${radius.lg}px ${radius.lg}px 0 0`, borderBottom: 0, paddingBottom: "env(safe-area-inset-bottom, 0px)" },
  top: { maxHeight: "100dvh", borderRadius: `0 0 ${radius.lg}px ${radius.lg}px`, borderTop: 0, paddingTop: "env(safe-area-inset-top, 0px)" },
});

export type OverlayProps = {
  onClose: () => void;
  /** "center": dialog card. "bottom": sheet from the bottom edge (phone dropdowns). "top": panel from the top edge (mobile menu). */
  placement?: Placement;
  role?: "dialog" | "alertdialog";
  /** id of the visible title. */
  labelledBy?: string;
  "aria-label"?: string;
  /** Max panel width for "center" (px). */
  width?: number;
  /** Tapping the scrim closes. Off for confirmations that need an explicit choice. */
  dismissOnScrim?: boolean;
  /** Element to focus first; default: the first focusable element in the panel. */
  initialFocus?: RefObject<HTMLElement | null>;
  panelStyle?: CSSProperties;
  children: ReactNode;
};

export function Overlay({
  onClose,
  placement = "center",
  role = "dialog",
  labelledBy,
  "aria-label": ariaLabel,
  width = 520,
  dismissOnScrim = true,
  initialFocus,
  panelStyle,
  children,
}: OverlayProps) {
  const [mounted, setMounted] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => setMounted(true), []);

  useEffect(() => {
    if (!mounted) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const unlock = lockScroll();
    const token = {};
    stack.push(token);
    const panel = panelRef.current;
    (initialFocus?.current ?? panel?.querySelector<HTMLElement>(FOCUSABLE) ?? panel)?.focus();

    // Slide/fade in with the Web Animations API (no keyframes stylesheet needed).
    if (panel && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      panel.animate(enter[placement], { duration: placement === "center" ? 180 : 260, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" });
    }

    const onKey = (e: KeyboardEvent) => {
      if (stack[stack.length - 1] !== token) return;
      // Anything inside (e.g. an open dropdown) that handled Escape calls preventDefault first.
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !panel) return;
      const items = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE));
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) return e.preventDefault();
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      stack.splice(stack.indexOf(token), 1);
      unlock();
      opener?.focus({ preventScroll: true });
    };
  }, [mounted, placement, initialFocus]);

  if (!mounted) return null;

  return createPortal(
    <div
      onMouseDown={(e) => {
        if (dismissOnScrim && e.target === e.currentTarget) onClose();
      }}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: z.overlay,
        display: "flex",
        justifyContent: "center",
        alignItems: placement === "bottom" ? "flex-end" : placement === "top" ? "flex-start" : "center",
        padding: placement === "center" ? 16 : 0,
        background: color.scrim,
        overscrollBehavior: "contain",
        boxSizing: "border-box",
      }}
    >
      <div
        ref={panelRef}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={ariaLabel}
        tabIndex={-1}
        style={{
          width: "100%",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
          boxSizing: "border-box",
          background: color.surface,
          color: color.text,
          border: `1px solid ${color.border}`,
          boxShadow: shadow.overlay,
          outline: "none",
          ...panelByPlacement(width)[placement],
          ...panelStyle,
        }}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
