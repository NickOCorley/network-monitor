"use client";

/**
 * One button that cycles Match system → Light → Dark. Sets `color-scheme` on <html> straight away
 * (every color token is a light-dark() pair, so the page repaints without a reload) and remembers
 * the choice in a cookie so the server renders the next page in the same mode: no flash.
 */
import { useState } from "react";
import { color, colorScheme, mix, radius, THEME_COOKIE, type ThemeChoice } from "@/ui/theme";

const OPTIONS: Record<ThemeChoice, { label: string; next: ThemeChoice; path: string }> = {
  system: { label: "Theme: match system", next: "light", path: "M3 4h18v12H3zM8 20h8M12 16v4" },
  light: { label: "Theme: light", next: "dark", path: "M12 4V2M12 22v-2M4 12H2M22 12h-2M5.6 5.6 4.2 4.2M19.8 19.8l-1.4-1.4M5.6 18.4l-1.4 1.4M19.8 4.2l-1.4 1.4M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10z" },
  dark: { label: "Theme: dark", next: "system", path: "M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z" },
};

export function ThemeSwitcher({ initial }: { initial: ThemeChoice }) {
  const [choice, setChoice] = useState<ThemeChoice>(initial);
  const [hover, setHover] = useState(false);
  const o = OPTIONS[choice];
  const pick = () => {
    const v = o.next;
    setChoice(v);
    document.documentElement.style.colorScheme = colorScheme[v];
    document.cookie = `${THEME_COOKIE}=${v}; path=/; max-age=31536000; samesite=lax`;
  };
  return (
    <button
      type="button"
      onClick={pick}
      onPointerEnter={(e) => e.pointerType === "mouse" && setHover(true)}
      onPointerLeave={() => setHover(false)}
      aria-label={`${o.label}. Change theme`}
      title={`${o.label} (click to change)`}
      style={{
        display: "grid",
        placeItems: "center",
        width: 40,
        height: 40,
        flex: "none",
        padding: 0,
        borderRadius: radius.pill,
        border: `1px solid ${hover ? color.borderStrong : color.border}`,
        background: hover ? color.sunken : mix(color.surface, 70),
        color: choice === "system" ? color.muted : color.accentStrong,
        cursor: "pointer",
        transition: "background 150ms ease, border-color 150ms ease, color 150ms ease, transform 180ms ease",
        transform: hover ? "rotate(-12deg)" : "none",
      }}
    >
      <svg width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={o.path} />
      </svg>
    </button>
  );
}
