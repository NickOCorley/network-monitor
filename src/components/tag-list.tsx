import Link from "next/link";
import { color, radius } from "@/ui/theme";

export const tagChip = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  padding: "1px 8px",
  borderRadius: radius.pill,
  border: `1px solid ${color.border}`,
  background: color.sunken,
  color: color.ink,
  fontSize: "0.76rem",
  fontWeight: 600,
  lineHeight: 1.6,
  textDecoration: "none",
  whiteSpace: "nowrap",
} as const;

/** A device's tags, each a link to the device list filtered by it. */
export function TagList({ tags, size = "sm" }: { tags: readonly string[]; size?: "sm" | "md" }) {
  if (!tags.length) return null;
  return (
    <span style={{ display: "inline-flex", flexWrap: "wrap", gap: 4 }}>
      {tags.map((t) => (
        <Link key={t} href={`/devices?tag=${encodeURIComponent(t)}`} title={`Devices tagged ${t}`} style={{ ...tagChip, fontSize: size === "md" ? "0.84rem" : tagChip.fontSize }}>
          {t}
        </Link>
      ))}
    </span>
  );
}
