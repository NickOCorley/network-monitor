"use client";

/**
 * Overhead Zero design system · toast (transient messages) · v1
 * Source of truth: overhead-zero/design-system/modules/toast.tsx. Copy verbatim to src/ui/toast.tsx.
 *
 * Short confirmations that don't need a place on the page: "Copied", "Added to your plate",
 * "Saved". Themed, stacked bottom-center, above the mobile action bar on phones.
 * Never for errors a visitor must fix (use <Notice> next to the problem) and never alert().
 * Spec: design-system/specs/messages.md.
 *
 *   // app/layout.tsx
 *   <ToastProvider aboveActionBar>{children}</ToastProvider>
 *   // any client component
 *   const toast = useToast();
 *   toast({ tone: "ok", message: "Copied to clipboard" });
 */
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ACTION_BAR_SPACE } from "./action-bar";
import { Icon } from "./icon";
import { tones, type Tone } from "./notice";
import { bp, breakpoint, color, mix, radius, shadow, z } from "./theme";

type ToastInput = { message: ReactNode; tone?: Tone; /** ms; 0 = stays until closed. Default 5000. */ duration?: number };
type ToastItem = ToastInput & { id: number };

const ToastContext = createContext<((t: ToastInput) => void) | null>(null);

/** Show a toast. Outside a <ToastProvider> it logs a warning instead of failing. */
export function useToast() {
  const push = useContext(ToastContext);
  return useCallback(
    (t: ToastInput) => {
      if (push) push(t);
      else console.warn("useToast() used outside <ToastProvider>:", t.message);
    },
    [push],
  );
}

export function ToastProvider({ children, aboveActionBar = false }: { children: ReactNode; /** The site renders <MobileActionBar>: lift toasts above it on small screens. */ aboveActionBar?: boolean }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const [mounted, setMounted] = useState(false);
  const nextId = useRef(1);
  useEffect(() => setMounted(true), []);

  const dismiss = useCallback((id: number) => setItems((list) => list.filter((t) => t.id !== id)), []);
  const push = useCallback((t: ToastInput) => {
    const id = nextId.current++;
    // Newest last; keep at most 3 on screen.
    setItems((list) => [...list, { ...t, id }].slice(-3));
  }, []);

  const lift = aboveActionBar ? ` + min(${ACTION_BAR_SPACE}px, ${bp.showBelow(breakpoint.nav)})` : "";

  return (
    <ToastContext.Provider value={push}>
      {children}
      {mounted
        ? createPortal(
            // Always mounted, so screen readers announce toasts as they're added.
            <div
              aria-live="polite"
              style={{
                position: "fixed",
                left: 0,
                right: 0,
                bottom: `calc(16px + env(safe-area-inset-bottom, 0px)${lift})`,
                zIndex: z.toast,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 8,
                padding: "0 12px",
                pointerEvents: "none",
              }}
            >
              {items.map((t) => (
                <ToastCard key={t.id} item={t} onClose={() => dismiss(t.id)} />
              ))}
            </div>,
            document.body,
          )
        : null}
    </ToastContext.Provider>
  );
}

function ToastCard({ item, onClose }: { item: ToastItem; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const t = tones[item.tone ?? "ok"];
  const duration = item.duration ?? 5000;
  // A ref, so new toasts arriving (which re-render this one) don't restart its timer.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      ref.current?.animate([{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }], { duration: 220, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" });
    }
    if (!duration) return;
    const timer = window.setTimeout(() => closeRef.current(), duration);
    return () => window.clearTimeout(timer);
  }, [duration]);

  return (
    <div
      ref={ref}
      role={item.tone === "bad" || item.tone === "warn" ? "alert" : "status"}
      style={{
        pointerEvents: "auto",
        display: "flex",
        alignItems: "center",
        gap: 10,
        width: "min(440px, 100%)",
        boxSizing: "border-box",
        padding: "6px 6px 6px 14px",
        borderRadius: radius.md,
        background: color.surface,
        border: `1px solid ${mix(t.fg, 30)}`,
        borderLeft: `4px solid ${t.fg}`,
        boxShadow: shadow.raised,
        color: color.text,
        fontSize: "0.95rem",
        lineHeight: 1.4,
      }}
    >
      <span style={{ color: t.fg, display: "flex" }}>
        <Icon name={t.icon} size={20} />
      </span>
      <div style={{ flex: 1, minWidth: 0, padding: "6px 0" }}>{item.message}</div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Dismiss"
        style={{ flex: "none", display: "grid", placeItems: "center", width: 40, height: 40, border: "none", borderRadius: radius.sm, background: "transparent", color: color.muted, cursor: "pointer" }}
      >
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
