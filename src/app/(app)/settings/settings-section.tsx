"use client";

import { useActionState, useEffect, useState } from "react";
import { saveSettingsSection, type FormState } from "@/app/(app)/actions";
import { Button } from "@/components/interactive";
import type { SettingField, SettingSection } from "@/lib/settings-fields";
import { Checkbox, Field, FormGrid, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { color, s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";
import { ChoiceCards } from "./choice-cards";
import { PresetField } from "./preset-field";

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
        <ChoiceCards key={f.field.key} name={f.field.key} legend={f.field.label} options={f.field.options!} value={choices[f.field.key] ?? ""} onChange={(x) => setChoices((c) => ({ ...c, [f.field.key]: x }))} error={err[f.field.key]} />
      ))}

      <FormGrid min={220}>
        {grid.map((f) => {
          const { key, label, type, placeholder } = f.field;
          const hint = hintFor(f.field);
          const id = `set-${key}`;
          // Hidden fields stay in the form so their saved values aren't wiped.
          const style = { ...(f.field.wide ? { gridColumn: "1 / -1" } : null), ...(shown(f.field) ? null : { display: "none" }) };
          if (type === "text" && f.field.presets?.length && shown(f.field)) {
            return <PresetField key={key} field={f.field} value={val(f)} hint={hint} note={sourceNote(f)} error={err[key]} />;
          }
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
