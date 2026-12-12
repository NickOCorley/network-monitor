"use client";

/**
 * The header's theme menu. Picking a theme puts its palette on <html> as custom properties straight
 * away (every color token reads one, so the page repaints without a reload) and remembers the choice
 * in a cookie so the server renders the next page in the same theme: no flash.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/ui/icon";
import { color, mix, radius, shadow, space, tap, THEME_COOKIE, themes, themeVars, z, type ThemeChoice } from "@/ui/theme";

const CHOICES = Object.keys(themes) as ThemeChoice[];
/** Tells the other switcher (the header has one per breakpoint) which theme is on now. */
const THEME_EVENT = "nm-theme-change";

function applyTheme(v: ThemeChoice) {
  const root = document.documentElement;
  for (const [k, val] of Object.entries(themeVars(v))) root.style.setProperty(k, val);
  root.style.colorScheme = themes[v].scheme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", themes[v].palette.subtle);
  document.cookie = `${THEME_COOKIE}=${v}; path=/; max-age=31536000; samesite=lax`;
  window.dispatchEvent(new CustomEvent<ThemeChoice>(THEME_EVENT, { detail: v }));
}

/** A tiny card in the theme's own colors: its background, a line of text and the accent. */
function Swatch({ v }: { v: ThemeChoice }) {
  const p = themes[v].palette;
  return (
    <span aria-hidden="true" style={{ display: "inline-flex", alignItems: "center", gap: 4, flex: "none", width: 34, height: 22, padding: "0 5px", boxSizing: "border-box", borderRadius: 6, background: p.surface, border: `1px solid ${p.borderStrong}` }}>
      <span style={{ width: 7, height: 7, borderRadius: "50%", background: p.accent, flex: "none" }} />
      <span style={{ height: 3, flex: 1, borderRadius: 2, background: p.text }} />
    </span>
  );
}

export function ThemeSwitcher({ initial }: { initial: ThemeChoice }) {
  const [choice, setChoice] = useState<ThemeChoice>(initial);
  const [open, setOpen] = useState(false);
  const [hover, setHover] = useState(false);
  /** Where the menu sits on screen, under the button with their right edges lined up. */
  const [place, setPlace] = useState<{ top: number; right: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();
  const placed = place !== null;

  useEffect(() => {
    const onTheme = (e: Event) => setChoice((e as CustomEvent<ThemeChoice>).detail);
    window.addEventListener(THEME_EVENT, onTheme);
    return () => window.removeEventListener(THEME_EVENT, onTheme);
  }, []);

  // The header's breakpoint wrappers clip what overflows them, so the menu is portaled to <body>
  // and placed from the button's position, kept in step while the page scrolls or resizes.
  useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    const measure = () => {
      const r = buttonRef.current?.getBoundingClientRect();
      if (r) setPlace({ top: r.bottom + 8, right: Math.max(8, window.innerWidth - r.right) });
    };
    measure();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!buttonRef.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false);
    };
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    document.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [open]);

  // Focus the current theme once the menu is on screen.
  useEffect(() => {
    if (placed) itemRefs.current[CHOICES.indexOf(choice)]?.focus({ preventScroll: true });
    // Only on opening: moving focus again when `choice` changes would fight the keyboard.
  }, [placed]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  const pick = (v: ThemeChoice) => {
    setChoice(v);
    applyTheme(v);
    close(true);
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = itemRefs.current.filter(Boolean) as HTMLButtonElement[];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    const to = (i: number) => {
      e.preventDefault();
      items[(i + items.length) % items.length]?.focus();
    };
    if (e.key === "ArrowDown") to(at + 1);
    else if (e.key === "ArrowUp") to(at - 1);
    else if (e.key === "Home") to(0);
    else if (e.key === "End") to(items.length - 1);
    else if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    } else if (e.key === "Tab") {
      // The menu lives at the end of <body>, so Tab from it would jump past the header: go back to the button.
      e.preventDefault();
      close(true);
    }
  };

  const label = `Theme: ${themes[choice].label}`;
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        onPointerEnter={(e) => e.pointerType === "mouse" && setHover(true)}
        onPointerLeave={() => setHover(false)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${label}. Change theme`}
        title={label}
        style={{
          display: "grid",
          placeItems: "center",
          width: 40,
          height: 40,
          flex: "none",
          padding: 0,
          borderRadius: radius.pill,
          border: `1px solid ${hover || open ? color.borderStrong : color.border}`,
          background: hover || open ? color.sunken : mix(color.surface, 70),
          color: color.accentStrong,
          cursor: "pointer",
          transition: "background 150ms ease, border-color 150ms ease, color 150ms ease, transform 180ms ease",
          transform: hover ? "rotate(-12deg)" : "none",
        }}
      >
        <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3a9 9 0 1 0 0 18c1.2 0 1.8-.9 1.8-1.8 0-.5-.2-.9-.5-1.3-.3-.4-.5-.8-.5-1.3 0-1 .8-1.8 1.8-1.8H17a4 4 0 0 0 4-4C21 6.6 17 3 12 3z" />
          <circle cx="7.5" cy="11" r="1" fill="currentColor" />
          <circle cx="10" cy="7" r="1" fill="currentColor" />
          <circle cx="14.5" cy="7" r="1" fill="currentColor" />
          <circle cx="17" cy="11" r="1" fill="currentColor" />
        </svg>
      </button>

      {open && place ? createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Theme"
          onKeyDown={onMenuKey}
          style={{
            position: "fixed",
            top: place.top,
            right: place.right,
            zIndex: z.dropdown,
            minWidth: 220,
            padding: space.xs,
            borderRadius: radius.md,
            border: `1px solid ${color.border}`,
            background: color.surface,
            boxShadow: shadow.raised,
          }}
        >
          {CHOICES.map((v, i) => {
            const on = v === choice;
            return (
              <button
                key={v}
                ref={(el) => {
                  itemRefs.current[i] = el;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                tabIndex={on ? 0 : -1}
                onClick={() => pick(v)}
                onPointerEnter={(e) => e.pointerType === "mouse" && e.currentTarget.focus()}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: space.sm + 2,
                  width: "100%",
                  minHeight: tap,
                  padding: "0 10px",
                  border: "none",
                  borderRadius: radius.sm,
                  background: on ? color.accentSoft : "transparent",
                  color: on ? color.accentStrong : color.text,
                  font: "inherit",
                  fontSize: "0.95rem",
                  fontWeight: on ? 650 : 500,
                  textAlign: "left",
                  cursor: "pointer",
                  outlineColor: color.accentStrong,
                  outlineOffset: -2,
                }}
              >
                <Swatch v={v} />
                <span style={{ flex: 1, whiteSpace: "nowrap" }}>{themes[v].label}</span>
                <Icon name="check" size={16} style={{ visibility: on ? "visible" : "hidden" }} />
              </button>
            );
          })}
        </div>,
        document.body,
      ) : null}
    </>
  );
}
