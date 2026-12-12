/**
 * Device type icons: one line-drawn glyph per type, used on the map, in device lists, the dashboard and
 * detail pages. Plain SVG, so it renders in server and client components alike. The shape carries the
 * type; a text label always sits beside it (or in aria-label), so nothing relies on the icon alone.
 */
import type { CSSProperties } from "react";
import { kindLabels } from "@/lib/format";
import { color, mix, radius } from "@/ui/theme";

const PATHS: Record<string, string> = {
  // Brick wall.
  firewall: "M3 5h18v14H3zM3 9.67h18M3 14.33h18M9 5v4.67M15 9.67v4.67M9 14.33V19M15 5v.01",
  // Classic router puck: a disc with arrows pointing out.
  router: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v4M10.5 8.5 12 7l1.5 1.5M12 17v-4M10.5 15.5 12 17l1.5-1.5M7 12h4M8.5 10.5 7 12l1.5 1.5M17 12h-4M15.5 10.5 17 12l-1.5 1.5",
  // A 1U box with a row of ports and link arrows.
  switch: "M2.5 9h19v7h-19zM6 12.5h1.5M9.5 12.5H11M13 12.5h1.5M16.5 12.5H18M7 6h10M15 4.5 17 6l-2 1.5M17 19H7M9 17.5 7 19l2 1.5",
  // Ceiling AP: wifi arcs over a disc.
  ap: "M5 9.5a10 10 0 0 1 14 0M8 12.5a5.5 5.5 0 0 1 8 0M12 15.5h.01M4 19.5h16",
  // Two rack units with drive lights.
  server: "M4 4h16v6.5H4zM4 13.5h16V20H4zM7.5 7.25h.01M7.5 16.75h.01M11 7.25h6M11 16.75h6",
  // Host with stacked VMs inside.
  hypervisor: "M3 4h18v16H3zM6.5 7.5h11v3h-11zM6.5 13.5h11v3h-11z",
  // A cube: the usual sign for a virtual machine.
  vm: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9",
  // Monitor on a stand.
  workstation: "M3 4h18v12H3zM8 20h8M12 16v4",
  // Database cylinder.
  storage: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  // Battery with a charge bolt.
  ups: "M5 6h13v12H5zM18 10h2v4h-2M12.5 8l-3 4.5h3.5l-3 4",
  printer: "M6 9V3h12v6M6 18H4v-7h16v7h-2M6 14h12v7H6zM16.5 12.5h.01",
  // Desk phone: handset over a keypad.
  phone: "M4 9.5C4 6 7.6 4 12 4s8 2 8 5.5l-3 1-1.5-2.5h-7L7 10.5zM6 13h12l1 7H5zM9.5 15.5h.01M12 15.5h.01M14.5 15.5h.01M9.5 17.75h.01M12 17.75h.01M14.5 17.75h.01",
  // Chip with pins.
  iot: "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4M10 10h4v4h-4z",
  unknown: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.7M12 17h.01",
  // Map-only nodes.
  subnet: "M12 3v5M4 13v-3h16v3M2 13h5v5H2zM9.5 13h5v5h-5zM17 13h5v5h-5zM9 3h6v5H9z",
  group: "M3 6h7l2 2h9v11H3z",
};

/** Network gear gets the accent tint so infrastructure stands out in a long list. */
const INFRA = new Set(["firewall", "router", "switch", "ap"]);

export function KindIcon({ kind, size = 18, style }: { kind: string; size?: number; style?: CSSProperties }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ display: "block", flex: "none", ...style }}>
      <path d={PATHS[kind] ?? PATHS.unknown} />
    </svg>
  );
}

/** The icon on a soft rounded tile. Decorative: put the type's name next to it. */
export function KindTile({ kind, size = 30, tone }: { kind: string; size?: number; tone?: "bad" }) {
  const infra = INFRA.has(kind);
  return (
    <span
      aria-hidden="true"
      style={{
        display: "inline-grid",
        placeItems: "center",
        width: size,
        height: size,
        flex: "none",
        borderRadius: size >= 40 ? radius.md : radius.sm,
        background: tone === "bad" ? mix(color.bad, 12) : infra ? color.accentSoft : color.sunken,
        color: tone === "bad" ? color.bad : infra ? color.accentStrong : color.text,
      }}
    >
      <KindIcon kind={kind} size={Math.round(size * 0.6)} />
    </span>
  );
}

/** Icon + type name, for tables and fact lists. */
export function KindLabel({ kind, sub, size = 28 }: { kind: string; sub?: string | null; size?: number }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 10, minWidth: 0 }}>
      <KindTile kind={kind} size={size} />
      <span style={{ display: "inline-flex", flexDirection: "column", minWidth: 0 }}>
        <span style={{ whiteSpace: "nowrap" }}>{kindLabels[kind] ?? kind}</span>
        {sub ? <span style={{ fontSize: "0.8rem", color: color.muted }}>{sub}</span> : null}
      </span>
    </span>
  );
}
