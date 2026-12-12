"use client";

import { useActionState, useEffect, useState } from "react";
import { saveSettingsSection, type FormState } from "@/app/(app)/actions";
import { Button } from "@/components/interactive";
import type { SettingField, SettingSection } from "@/lib/settings-fields";
import { Checkbox, Field, FormGrid, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { color, mix, radius, ring, s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";

export type FieldState = {
  field: SettingField;
  /** Current effective value (never sent for secrets). */
  value: string;
  source: "portal" | "env" | "default";
  /** Secrets: whether one is stored, and whether it could be decrypted. */
  secretSet?: boolean;
  unreadable?: boolean;
};

const sourceNote = (f: FieldState) => (f.source === "env" ? "Currently set in the environment (.env). Saving here overrides it." : null);

export function SettingsSectionForm({ section, fields, testLabel }: { section: SettingSection; fields: FieldState[]; testLabel?: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveSettingsSection.bind(null, section), null);
  const [intent, setIntent] = useState<"save" | "test">("save");
  const toast = useToast();
  useEffect(() => {
    // Plain saves get a toast; test results stay on the page where they can be read.
    if (state?.ok && !testLabel) toast({ tone: "ok", message: state.ok });
  }, [state, toast, testLabel]);

  const err = state?.fieldErrors ?? {};
  const v = state?.values ?? {};
  const val = (f: FieldState) => v[f.field.key] ?? f.value;

  // Choice fields drive which other fields show, so they're controlled.
  const [choices, setChoices] = useState<Record<string, string>>(() => Object.fromEntries(fields.filter((f) => f.field.type === "choice").map((f) => [f.field.key, val(f)])));
  const shown = (f: SettingField) => !f.showWhen || f.showWhen.values.includes(choices[f.showWhen.key] ?? "");
  const hintFor = (f: SettingField) => (f.hintWhen ? (f.hintWhen.hints[choices[f.hintWhen.key] ?? ""] ?? f.hint) : f.hint);

  const choiceFields = fields.filter((f) => f.field.type === "choice");
  const grid = fields.filter((f) => f.field.type !== "bool" && f.field.type !== "choice");
  const toggles = fields.filter((f) => f.field.type === "bool");

  return (
    <form action={action} noValidate style={s.stack(space.lg)} key={JSON.stringify(v)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      {state?.ok && testLabel ? <Notice tone="ok">{state.ok}</Notice> : null}

      {choiceFields.map((f) => (
        <ChoiceCards key={f.field.key} field={f.field} value={choices[f.field.key] ?? ""} onChange={(x) => setChoices((c) => ({ ...c, [f.field.key]: x }))} error={err[f.field.key]} />
      ))}

      <FormGrid min={220}>
        {grid.map((f) => {
          const { key, label, type, placeholder } = f.field;
          const hint = hintFor(f.field);
          const id = `set-${key}`;
          // Hidden fields stay in the form so their saved values aren't wiped.
          const style = { ...(f.field.wide ? { gridColumn: "1 / -1" } : null), ...(shown(f.field) ? null : { display: "none" }) };
          if (type === "secret") {
            const note = f.unreadable
              ? "The saved value can't be read (this server's session secret changed). Enter it again."
              : f.secretSet
                ? `Saved${f.source === "env" ? " in the .env file" : ""}. Leave blank to keep it.`
                : hint;
            return (
              <Field key={key} label={label} htmlFor={id} hint={note} error={err[key]} style={style}>
                <Input id={id} name={key} type="password" autoComplete="new-password" placeholder={f.secretSet ? "••••••••" : placeholder} invalid={!!err[key]} />
                {f.secretSet && f.source === "portal" ? <Checkbox name={`${key}__clear`} label="Remove the saved value" style={{ minHeight: 0, paddingTop: 4 }} /> : null}
              </Field>
            );
          }
          return (
            <Field key={key} label={label} htmlFor={id} hint={[hint, sourceNote(f)].filter(Boolean).join(" ") || undefined} error={err[key]} style={style}>
              <Input
                id={id}
                name={key}
                defaultValue={val(f)}
                placeholder={placeholder ?? f.field.default}
                inputMode={type === "number" ? (f.field.decimals ? "decimal" : "numeric") : undefined}
                autoComplete="off"
                spellCheck={false}
                invalid={!!err[key]}
              />
            </Field>
          );
        })}
      </FormGrid>

      {toggles.length ? (
        <div style={s.stack(0)}>
          {toggles.map((f) => (
            <Checkbox key={f.field.key} name={f.field.key} label={f.field.label} defaultChecked={val(f) === "true"} />
          ))}
        </div>
      ) : null}

      <div style={{ ...s.row(space.sm), paddingTop: space.md, borderTop: `1px solid ${color.border}` }}>
        <Button type="submit" pending={pending && intent === "save"} disabled={pending} onClick={() => setIntent("save")}>
          {pending && intent === "save" ? "Saving…" : "Save"}
        </Button>
        {testLabel ? (
          <Button type="submit" name="intent" value="test" variant="secondary" pending={pending && intent === "test"} disabled={pending} onClick={() => setIntent("test")}>
            {pending && intent === "test" ? "Testing…" : testLabel}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** A choice as selectable cards (radio buttons underneath, so keyboard and screen readers work as usual). */
function ChoiceCards({ field, value, onChange, error }: { field: SettingField; value: string; onChange: (v: string) => void; error?: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  return (
    <fieldset style={{ margin: 0, padding: 0, border: 0, minWidth: 0, ...s.stack(space.sm) }}>
      <legend style={{ padding: 0, marginBottom: space.sm, fontSize: "0.92rem", fontWeight: 650, color: color.ink }}>{field.label}</legend>
      <div style={s.grid(200, space.sm)}>
        {field.options!.map((o) => {
          const on = value === o.value;
          const id = `set-${field.key}-${o.value}`;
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
                name={field.key}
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
      {error ? <span style={{ fontSize: "0.875rem", color: color.bad, fontWeight: 550 }}>{error}</span> : null}
    </fieldset>
  );
}
