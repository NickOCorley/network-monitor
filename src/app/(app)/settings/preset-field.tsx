"use client";

import { useState, type CSSProperties } from "react";
import { Button } from "@/components/interactive";
import type { FieldGuide, SettingField } from "@/lib/settings-fields";
import { Field, Input } from "@/ui/form";
import { color, font, radius, s, space } from "@/ui/theme";
import { ChoiceCards } from "./choice-cards";

const CUSTOM = "__custom";
const normalize = (v: string) => v.replace(/\s+/g, "").toLowerCase();

/** The preset a saved value is, if any (spacing and letter case don't matter). */
function presetFor(field: SettingField, value: string): string | null {
  const v = normalize(value);
  // Empty means the default is used.
  if (!v) return field.default ? presetFor(field, field.default) : null;
  return field.presets?.find((p) => [p.value, ...(p.aliases ?? [])].some((x) => normalize(x) === v))?.value ?? null;
}

const code: CSSProperties = {
  fontFamily: font.mono,
  fontSize: "0.84rem",
  lineHeight: 1.5,
  color: color.ink,
  background: color.subtle,
  border: `1px solid ${color.border}`,
  borderRadius: radius.sm,
  padding: "2px 7px",
  // Long filters wrap instead of scrolling sideways.
  overflowWrap: "anywhere",
};

/**
 * A text setting with common values as cards and a "Custom" card for typing your own. Only the text
 * is submitted (under the field's key), so the server sees the same value as a plain text box.
 */
export function PresetField({ field, value, hint, note, error }: { field: SettingField; value: string; hint?: string; note?: string | null; error?: string }) {
  const initial = presetFor(field, value);
  const [choice, setChoice] = useState(error ? CUSTOM : (initial ?? CUSTOM));
  const [custom, setCustom] = useState(initial && !error ? "" : value);
  const id = `set-${field.key}`;

  const pick = (next: string) => {
    // Going to Custom starts from the filter that was picked, so it can be edited rather than retyped.
    if (next === CUSTOM && (!custom.trim() || presetFor(field, custom))) setCustom(choice === CUSTOM ? custom : choice);
    setChoice(next);
  };
  const use = (example: string) => {
    setCustom(example);
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };

  const options = [...field.presets!.map(({ value, label, hint }) => ({ value, label, hint })), { value: CUSTOM, label: "Custom", hint: "Write your own LDAP filter." }];
  const submitted = choice === CUSTOM ? custom : choice;

  return (
    <div style={{ gridColumn: "1 / -1", minWidth: 0 }}>
      <ChoiceCards name={`${field.key}__preset`} legend={field.label} options={options} value={choice} onChange={pick} min={170}>
        <input type="hidden" name={field.key} value={submitted} />
        {choice === CUSTOM ? (
          <div style={{ ...s.stack(space.sm), marginTop: space.xs }}>
            <Field label="Custom filter" htmlFor={id} hint={[hint, note].filter(Boolean).join(" ") || undefined} error={error}>
              <Input
                id={id}
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
                placeholder={field.default}
                autoComplete="off"
                spellCheck={false}
                invalid={!!error}
                style={{ fontFamily: font.mono, fontSize: "0.95rem" }}
              />
            </Field>
            {field.guide ? <Guide guide={field.guide} onUse={use} /> : null}
          </div>
        ) : (
          <p style={{ ...s.small, overflowWrap: "anywhere" }}>
            Filter used: <code style={code}>{choice}</code>
            {note ? <span style={{ display: "block", marginTop: 4 }}>{note}</span> : null}
          </p>
        )}
      </ChoiceCards>
    </div>
  );
}

function Guide({ guide, onUse }: { guide: FieldGuide; onUse: (code: string) => void }) {
  return (
    <details style={{ border: `1px solid ${color.border}`, borderRadius: radius.md, background: color.surface }}>
      <summary style={{ cursor: "pointer", padding: "12px 14px", ...s.small, fontWeight: 650, color: color.link }}>{guide.title}</summary>
      <div style={{ ...s.stack(space.md), padding: `0 14px 14px` }}>
        <p style={s.small}>{guide.intro}</p>

        <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "minmax(0, max-content) minmax(0, 1fr)", gap: "8px 14px", alignItems: "baseline" }}>
          {guide.rules.map((r) => (
            <div key={r.code} style={{ display: "contents" }}>
              <dt>
                <code style={code}>{r.code}</code>
              </dt>
              <dd style={{ ...s.small, margin: 0 }}>{r.meaning}</dd>
            </div>
          ))}
        </dl>

        <div style={s.stack(space.sm)}>
          <h4 style={{ margin: 0, fontSize: "0.9rem", fontWeight: 650, color: color.ink }}>Examples</h4>
          {guide.examples.map((x) => (
            <div key={x.code} style={{ ...s.stack(4), paddingTop: space.sm, borderTop: `1px solid ${color.border}` }}>
              <div style={{ display: "flex", alignItems: "flex-start", gap: space.sm }}>
                <code style={{ ...code, flex: 1, minWidth: 0, padding: "6px 10px" }}>{x.code}</code>
                <Button variant="secondary" onClick={() => onUse(x.code)} aria-label={`Use the filter: ${x.meaning}`} style={{ flex: "none", minHeight: 34, padding: "4px 14px", fontSize: "0.85rem" }}>
                  Use
                </Button>
              </div>
              <span style={s.small}>{x.meaning}</span>
            </div>
          ))}
        </div>

        {guide.notes?.length ? (
          <ul style={{ ...s.small, margin: 0, paddingLeft: "1.2em", ...s.stack(4) }}>
            {guide.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </details>
  );
}
