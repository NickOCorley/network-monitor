"use client";

import { useActionState, useEffect, useRef } from "react";
import { changeAdminPassword, type FormState } from "@/app/(app)/actions";
import { Button } from "@/components/interactive";
import { Field, FormGrid, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { s, space } from "@/ui/theme";

export function ChangePasswordForm({ username }: { username: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(changeAdminPassword, null);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);
  const err = state?.fieldErrors ?? {};
  return (
    <form ref={formRef} action={action} noValidate style={s.stack(space.md)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      {state?.ok ? <Notice tone="ok">{state.ok}</Notice> : null}
      {/* Lets password managers file the new password under the right account. */}
      <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
      <FormGrid min={220}>
        <Field label="Current password" htmlFor="pw-current" error={err.current}>
          <Input id="pw-current" name="current" type="password" autoComplete="current-password" invalid={!!err.current} />
        </Field>
        <Field label="New password" htmlFor="pw-new" error={err.password} hint="At least 12 characters.">
          <Input id="pw-new" name="password" type="password" autoComplete="new-password" invalid={!!err.password} />
        </Field>
        <Field label="New password again" htmlFor="pw-confirm" error={err.confirm}>
          <Input id="pw-confirm" name="confirm" type="password" autoComplete="new-password" invalid={!!err.confirm} />
        </Field>
      </FormGrid>
      <div>
        <Button type="submit" pending={pending}>
          {pending ? "Changing…" : "Change password"}
        </Button>
      </div>
    </form>
  );
}
