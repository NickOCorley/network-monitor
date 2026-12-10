import { bp, gradient, mix, color } from "@/ui/theme";

/** Wordmark: the network glyph on a brand-gradient tile, and the app name in the surrounding text color. */
export function Logo({ size = 30, nameFrom }: { size?: number; /** Hide the name below this width (px), e.g. in a crowded phone header. */ nameFrom?: number }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 10, fontWeight: 750, fontSize: "1.05rem", letterSpacing: "-0.015em", whiteSpace: "nowrap" }}>
      <span
        aria-hidden="true"
        style={{ display: "grid", placeItems: "center", width: size, height: size, borderRadius: Math.round(size * 0.3), background: gradient.accent, color: "#ffffff", boxShadow: `0 4px 12px ${mix(color.accent, 35)}, inset 0 1px 0 rgba(255, 255, 255, 0.25)` }}
      >
        <svg width={Math.round(size * 0.6)} height={Math.round(size * 0.6)} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="2.5" width="6" height="5" rx="1" />
          <rect x="2.5" y="16.5" width="6" height="5" rx="1" />
          <rect x="15.5" y="16.5" width="6" height="5" rx="1" />
          <path d="M12 7.5v4.5M5.5 16.5V12h13v4.5" />
        </svg>
      </span>
      {nameFrom ? <span style={{ maxWidth: bp.showAbove(nameFrom), overflow: "hidden" }}>Network Monitor</span> : "Network Monitor"}
    </span>
  );
}
