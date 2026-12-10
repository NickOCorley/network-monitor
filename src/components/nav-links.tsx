"use client";

import { HoverLink } from "./interactive";
import { usePathname } from "next/navigation";
import { isActive, type NavItem } from "@/ui/mobile-nav";
import { color, radius, s, space } from "@/ui/theme";

/** Desktop nav with the current section marked. */
export function NavLinks({ items }: { items: readonly NavItem[] }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" style={{ ...s.row(space.xs), flexWrap: "nowrap", padding: 4 }}>
      {items.map((item) => {
        const active = isActive(item.href, pathname);
        return (
          <HoverLink
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            style={{
              display: "inline-flex",
              alignItems: "center",
              minHeight: 40,
              padding: "0 14px",
              borderRadius: radius.pill,
              color: active ? color.accentStrong : color.text,
              background: active ? color.accentSoft : "transparent",
              textDecoration: "none",
              fontWeight: active ? 700 : 550,
              whiteSpace: "nowrap",
            }}
            hoverStyle={active ? { background: color.accentSoft } : { background: color.sunken, color: color.ink }}
          >
            {item.label}
          </HoverLink>
        );
      })}
    </nav>
  );
}
