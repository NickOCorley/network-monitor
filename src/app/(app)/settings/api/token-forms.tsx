"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/interactive";
import { useConfirm } from "@/ui/dialog";
import { Field, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { color, font, radius, s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";
import { createToken, revokeToken, type TokenState } from "./actions";

/** Makes a token and shows it once, with a copy button. */
export function CreateToken() {
  const [state, action, pending] = useActionState<TokenState, FormData>(createToken, null);
  const [copied, setCopied] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.token) {
      formRef.current?.reset();
      setCopied(false);
    }
  }, [state]);
  return (
    <div style={s.stack(space.md)}>
      <form ref={formRef} action={action} noValidate style={{ ...s.row(space.sm), alignItems: "flex-end" }}>
        <div style={{ flex: "1 1 260px", maxWidth: 360 }}>
          <Field label="New token for" htmlFor="token-name" error={state?.error}>
            <Input id="token-name" name="name" placeholder="Prometheus" maxLength={60} autoComplete="off" invalid={Boolean(state?.error)} />
          </Field>
        </div>
        <Button type="submit" pending={pending}>
          {pending ? "Making…" : "Make token"}
        </Button>
      </form>
      {state?.token ? (
        <Notice tone="ok">
          <div style={s.stack(space.sm)}>
            <span>
              Token for <strong>{state.name}</strong>. Copy it now: it isn&apos;t shown again, and only a hash of it is kept.
            </span>
            <div style={{ ...s.row(space.sm), alignItems: "center" }}>
              <code style={{ fontFamily: font.mono, fontSize: "0.84rem", padding: "6px 10px", background: color.surface, border: `1px solid ${color.border}`, borderRadius: radius.sm, overflowWrap: "anywhere", userSelect: "all" }}>{state.token}</code>
              <Button
                variant="secondary"
                style={{ minHeight: 36, padding: "4px 12px", fontSize: "0.86rem" }}
                onClick={async () => {
                  await navigator.clipboard.writeText(state.token!);
                  setCopied(true);
                }}
              >
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
          </div>
        </Notice>
      ) : null}
    </div>
  );
}

export function RevokeToken({ id, name }: { id: number; name: string }) {
  const [confirm, dialog] = useConfirm();
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <>
      <Button
        variant="ghost"
        style={{ minHeight: 36, padding: "4px 12px", fontSize: "0.86rem", color: color.bad }}
        pending={pending}
        onClick={async () => {
          const ok = await confirm({ title: `Revoke "${name}"?`, detail: "Anything using this token gets “401 Unauthorized” from now on. This can't be undone; make a new token instead.", confirmLabel: "Revoke", danger: true });
          if (!ok) return;
          start(async () => {
            await revokeToken(id);
            toast({ tone: "ok", message: `"${name}" revoked` });
          });
        }}
      >
        Revoke
      </Button>
      {dialog}
    </>
  );
}
