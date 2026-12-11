import { bp } from "@/ui/theme";

/**
 * The Slice mark (from sliceapp.info, public/svg/img-slice-logo.svg, without its no-op clip paths).
 * src/app/icon.svg is the same drawing.
 */
export function SliceMark({ size = 30 }: { size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 150 150" style={{ flex: "none", display: "block" }}>
      <path
        fill="#12d4f4"
        fillRule="evenodd"
        d="M 1.105 53.875 C 1.105 83.016 24.73 106.641 53.871 106.641 L 96.09 106.641 C 101.918 106.641 106.641 101.918 106.641 96.09 C 106.641 90.258 101.918 85.535 96.09 85.535 L 53.871 85.535 C 36.387 85.535 22.215 71.359 22.215 53.875 C 22.215 36.387 36.387 22.215 53.871 22.215 L 96.09 22.215 C 101.918 22.215 106.641 17.488 106.641 11.66 C 106.641 5.832 101.918 1.105 96.09 1.105 L 53.871 1.105 C 24.73 1.105 1.105 24.73 1.105 53.875 Z"
      />
      <path
        fill="#1097ea"
        fillRule="evenodd"
        d="M 148.855 96.09 C 148.855 66.945 125.23 43.32 96.09 43.32 L 53.871 43.32 C 48.047 43.32 43.32 48.047 43.32 53.875 C 43.32 59.703 48.047 64.426 53.871 64.426 L 96.09 64.426 C 113.574 64.426 127.746 78.602 127.746 96.09 C 127.746 113.574 113.574 127.75 96.09 127.75 L 53.871 127.75 C 48.047 127.75 43.32 132.473 43.32 138.301 C 43.32 144.129 48.047 148.855 53.871 148.855 L 96.09 148.855 C 125.23 148.855 148.855 125.23 148.855 96.09 Z"
      />
      <path
        fill="#0165cd"
        fillRule="evenodd"
        d="M 11.66 53.875 C 11.66 77.09 31.852 96.09 55.105 96.09 L 95.914 96.09 C 102.703 96.09 103.055 85.641 96.262 85.535 L 53.875 85.535 C 45.148 85.535 37.199 81.98 31.5 76.246 C 25.801 70.582 22.285 62.738 22.215 54.086 L 22.215 53.664 C 22.285 45.008 25.801 37.164 31.5 31.5 C 37.199 25.766 45.148 22.215 53.875 22.215 L 96.262 22.215 C 103.055 22.109 102.703 11.66 95.914 11.66 L 55.105 11.66 C 31.852 11.66 11.66 30.656 11.66 53.875 Z"
      />
      <path
        fill="#0167cd"
        fillRule="evenodd"
        d="M 138.301 96.09 C 138.301 72.871 118.109 53.875 94.855 53.875 L 54.051 53.875 C 47.262 53.875 46.91 64.32 53.699 64.426 L 96.09 64.426 C 104.813 64.426 112.762 67.98 118.461 73.715 C 124.16 79.379 127.676 87.223 127.746 95.879 L 127.746 96.301 C 127.676 104.953 124.16 112.797 118.461 118.461 C 112.762 124.195 104.813 127.75 96.09 127.75 L 53.699 127.75 C 46.91 127.855 47.262 138.301 54.051 138.301 L 94.855 138.301 C 118.109 138.301 138.301 119.305 138.301 96.09 Z"
      />
    </svg>
  );
}

/** Wordmark: the Slice mark and "Slice Network Monitor", in the surrounding text color. */
export function Logo({
  size = 30,
  nameFrom,
  longNameWidth,
}: {
  size?: number;
  /** Hide the name below this width (px), e.g. in a crowded phone header. */
  nameFrom?: number;
  /** CSS max-width for the "Network Monitor" part: 0 leaves just "Slice" where space is tight (see AppHeader). */
  longNameWidth?: string;
}) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 10, fontSize: "1.05rem", letterSpacing: "-0.015em", whiteSpace: "nowrap" }}>
      <SliceMark size={size} />
      <span style={{ display: "inline-flex", overflow: "hidden", ...(nameFrom ? { maxWidth: bp.showAbove(nameFrom) } : {}) }}>
        <span style={{ fontWeight: 750 }}>Slice</span>
        {/* The space is inside the part that can be hidden, so "Slice" alone has no trailing gap. */}
        <span style={{ fontWeight: 550, overflow: "hidden", ...(longNameWidth ? { maxWidth: longNameWidth } : {}) }}>{" Network Monitor"}</span>
      </span>
    </span>
  );
}
