"use client";

import { useActionState } from "react";
import { Button } from "@/components/interactive";
import { Field, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { s, space } from "@/ui/theme";
import { createAdmin, type SetupState } from "./actions";

export function SetupForm() {
  const [state, action, pending] = useActionState<SetupState, FormData>(createAdmin, null);
  const err = state?.fieldErrors ?? {};
  return (
    <form action={action} noValidate style={s.stack(space.md)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      <Field label="Setup code" htmlFor="code" error={err.code} hint="Like ABCD-EFGH-JKLM. A new code is made each time the app starts, until the account exists.">
        <Input id="code" name="code" autoComplete="off" autoCapitalize="characters" spellCheck={false} invalid={!!err.code} placeholder="XXXX-XXXX-XXXX" />
      </Field>
      <Field label="User name" htmlFor="username" error={err.username}>
        <Input id="username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} defaultValue={state?.username ?? "admin"} invalid={!!err.username} />
      </Field>
      <Field label="Password" htmlFor="password" error={err.password} hint="At least 12 characters. A few random words work well.">
        <Input id="password" name="password" type="password" autoComplete="new-password" invalid={!!err.password} />
      </Field>
      <Field label="Password again" htmlFor="confirm" error={err.confirm}>
        <Input id="confirm" name="confirm" type="password" autoComplete="new-password" invalid={!!err.confirm} />
      </Field>
      <Button type="submit" pending={pending} block>
        {pending ? "Creating…" : "Create account and sign in"}
      </Button>
    </form>
  );
}
