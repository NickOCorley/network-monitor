import { space } from "@/ui/theme";

/** Wordmark: a small network glyph and the app name. Takes the surrounding text color. */
export function Logo({ size = 22 }: { size?: number }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: space.sm, fontWeight: 750, fontSize: "1.05rem", letterSpacing: "-0.01em", whiteSpace: "nowrap" }}>
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="9" y="2.5" width="6" height="5" rx="1" />
        <rect x="2.5" y="16.5" width="6" height="5" rx="1" />
        <rect x="15.5" y="16.5" width="6" height="5" rx="1" />
        <path d="M12 7.5v4.5M5.5 16.5V12h13v4.5" />
      </svg>
      Network Monitor
    </span>
  );
}
