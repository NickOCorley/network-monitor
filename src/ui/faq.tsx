/**
 * Overhead Zero design system · faq (accordion) · v1
 * Source of truth: overhead-zero/design-system/modules/faq.tsx. Copy verbatim to src/ui/faq.tsx.
 *
 * Questions and answers with native <details>: no client JS, keyboard and screen-reader friendly,
 * and answers stay in the HTML for search engines. Pair with FAQPage JSON-LD on the page if wanted.
 */
import type { ReactNode } from "react";
import { Icon } from "./icon";
import { color, radius, s, space } from "./theme";

export function Faq({ items }: { items: readonly { q: string; a: ReactNode }[] }) {
  return (
    <div style={{ border: `1px solid ${color.border}`, borderRadius: radius.lg, background: color.surface, overflow: "hidden" }}>
      {items.map((item, i) => (
        <details key={item.q} style={{ borderTop: i ? `1px solid ${color.border}` : undefined }}>
          <summary
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: space.md,
              minHeight: 56,
              padding: "14px clamp(16px, 3vw, 24px)",
              boxSizing: "border-box",
              listStyle: "none",
              cursor: "pointer",
              fontWeight: 650,
              fontSize: "1.02rem",
              color: color.ink,
              outlineColor: color.accentStrong,
              outlineOffset: -3,
              WebkitTapHighlightColor: "transparent",
            }}
          >
            {item.q}
            <Icon name="plus" size={18} style={{ color: color.accentStrong }} />
          </summary>
          <div style={{ ...s.body, color: color.muted, padding: "0 clamp(16px, 3vw, 24px) 18px" }}>{item.a}</div>
        </details>
      ))}
    </div>
  );
}
