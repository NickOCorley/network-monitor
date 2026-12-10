"use client";

import { useActionState, useEffect } from "react";
import { saveSettingsSection, type FormState } from "@/app/(app)/actions";
import type { SettingField, SettingSection } from "@/lib/settings-fields";
import { Button, buttonStyle } from "@/ui/components";
import { Checkbox, Field, FormGrid, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { s, space } from "@/ui/theme";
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

const sourceNote = (f: FieldState) => (f.source === "env" ? "Currently from the .env file. Saving here overrides it." : null);

export function SettingsSectionForm({ section, fields, testLabel }: { section: SettingSection; fields: FieldState[]; testLabel?: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveSettingsSection.bind(null, section), null);
  const toast = useToast();
  useEffect(() => {
    // Plain saves get a toast; test results stay on the page where they can be read.
    if (state?.ok && !testLabel) toast({ tone: "ok", message: state.ok });
  }, [state, toast, testLabel]);

  const err = state?.fieldErrors ?? {};
  const v = state?.values ?? {};
  const val = (f: FieldState) => v[f.field.key] ?? f.value;
  const grid = fields.filter((f) => f.field.type !== "bool");
  const toggles = fields.filter((f) => f.field.type === "bool");

  return (
    <form action={action} noValidate style={s.stack(space.md)} key={JSON.stringify(v)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      {state?.ok && testLabel ? <Notice tone="ok">{state.ok}</Notice> : null}

      <FormGrid min={220}>
        {grid.map((f) => {
          const { key, label, type, placeholder, hint } = f.field;
          const id = `set-${key}`;
          const wide = f.field.wide ? { gridColumn: "1 / -1" } : undefined;
          if (type === "secret") {
            const note = f.unreadable
              ? "The saved value can't be read (SESSION_SECRET changed). Enter it again."
              : f.secretSet
                ? `Saved${f.source === "env" ? " in the .env file" : ""}. Leave blank to keep it.`
                : hint;
            return (
              <Field key={key} label={label} htmlFor={id} hint={note} error={err[key]} style={wide}>
                <Input id={id} name={key} type="password" autoComplete="new-password" placeholder={f.secretSet ? "••••••••" : placeholder} invalid={!!err[key]} />
                {f.secretSet && f.source === "portal" ? <Checkbox name={`${key}__clear`} label="Remove the saved value" style={{ minHeight: 0, paddingTop: 4 }} /> : null}
              </Field>
            );
          }
          return (
            <Field key={key} label={label} htmlFor={id} hint={[hint, sourceNote(f)].filter(Boolean).join(" ") || undefined} error={err[key]} style={wide}>
              <Input
                id={id}
                name={key}
                defaultValue={val(f)}
                placeholder={placeholder ?? f.field.default}
                inputMode={type === "number" ? "numeric" : undefined}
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

      <div style={s.row(space.sm)}>
        <Button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
        {testLabel ? <TestButton label={testLabel} disabled={pending} /> : null}
      </div>
    </form>
  );
}

/** Second submit button: the action sees intent=test and runs a connection test after saving. */
function TestButton({ label, disabled }: { label: string; disabled: boolean }) {
  return (
    <button type="submit" name="intent" value="test" disabled={disabled} style={buttonStyle("secondary", disabled ? { opacity: 0.6, cursor: "not-allowed" } : undefined)}>
      {label}
    </button>
  );
}
