"use client";

import { useActionState } from "react";
import { Button } from "@/components/interactive";
import { Field, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { s, space } from "@/ui/theme";
import { signIn, type LoginState } from "./actions";

export function LoginForm({ domainHint }: { domainHint: string | null }) {
  const [state, action, pending] = useActionState<LoginState, FormData>(signIn, null);
  return (
    <form action={action} noValidate style={s.stack(space.md)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      <Field label="User name" htmlFor="username" hint={domainHint ?? undefined}>
        <Input id="username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} defaultValue={state?.username ?? ""} />
      </Field>
      <Field label="Password" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" />
      </Field>
      <Button type="submit" pending={pending} block>
        {pending ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
