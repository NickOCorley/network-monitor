"use client";

import { useState, type ReactNode } from "react";
import { color, mix, radius, ring, s, space } from "@/ui/theme";

export type ChoiceOption = { value: string; label: string; hint?: string };

/** A choice as selectable cards (radio buttons underneath, so keyboard and screen readers work as usual). */
export function ChoiceCards({
  name,
  legend,
  options,
  value,
  onChange,
  error,
  min = 200,
  children,
}: {
  /** The radios' form name. */
  name: string;
  legend: ReactNode;
  options: ChoiceOption[];
  value: string;
  onChange: (v: string) => void;
  error?: string;
  /** Narrowest a card gets before the row wraps. */
  min?: number;
  /** Shown under the cards, inside the fieldset (a hint, a custom box). */
  children?: ReactNode;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  return (
    <fieldset style={{ margin: 0, padding: 0, border: 0, minWidth: 0, ...s.stack(space.sm) }}>
      <legend style={{ padding: 0, marginBottom: space.sm, fontSize: "0.92rem", fontWeight: 650, color: color.ink }}>{legend}</legend>
      <div style={s.grid(min, space.sm)}>
        {options.map((o) => {
          const on = value === o.value;
          const id = `set-${name}-${o.value}`;
          return (
            <label
              key={o.value}
              htmlFor={id}
              onPointerEnter={(e) => e.pointerType === "mouse" && setHover(o.value)}
              onPointerLeave={() => setHover(null)}
              style={{
                display: "flex",
                gap: 10,
                alignItems: "flex-start",
                padding: on ? "11px 13px" : "12px 14px",
                borderRadius: radius.md,
                border: `${on ? 2 : 1}px solid ${on ? color.accentStrong : hover === o.value ? color.borderStrong : color.border}`,
                background: on ? color.accentSoft : hover === o.value ? color.subtle : color.surface,
                boxShadow: focus === o.value ? ring() : on ? `0 4px 14px ${mix(color.accent, 14)}` : "none",
                cursor: "pointer",
                transition: "background-color 150ms ease, border-color 150ms ease, box-shadow 200ms ease",
              }}
            >
              <input
                id={id}
                type="radio"
                name={name}
                value={o.value}
                checked={on}
                onChange={() => onChange(o.value)}
                onFocus={(e) => e.currentTarget.matches(":focus-visible") && setFocus(o.value)}
                onBlur={() => setFocus(null)}
                style={{ flex: "none", width: 18, height: 18, margin: "2px 0 0", accentColor: color.accentStrong, cursor: "pointer" }}
              />
              <span style={s.stack(2)}>
                <span style={{ fontWeight: 650, color: on ? color.accentStrong : color.ink, fontSize: "0.95rem" }}>{o.label}</span>
                {o.hint ? <span style={{ ...s.small, fontSize: "0.82rem" }}>{o.hint}</span> : null}
              </span>
            </label>
          );
        })}
      </div>
      {children}
      {error ? <span style={{ fontSize: "0.875rem", color: color.bad, fontWeight: 550 }}>{error}</span> : null}
    </fieldset>
  );
}
