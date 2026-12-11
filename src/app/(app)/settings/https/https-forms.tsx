"use client";

import { useActionState, useEffect, useRef } from "react";
import { installHttpsCertificate, makeSelfSignedCertificate, type FormState } from "@/app/(app)/actions";
import { Button } from "@/components/interactive";
import { useConfirm } from "@/ui/dialog";
import { Field, FormGrid, Input, TextArea } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { s, space } from "@/ui/theme";

export function InstallCertificateForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(installHttpsCertificate, null);
  const err = state?.fieldErrors ?? {};
  return (
    <form action={action} noValidate style={s.stack(space.md)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      {state?.ok ? <Notice tone="ok" title="Certificate installed">{state.ok}</Notice> : null}
      <FormGrid min={260}>
        <Field label="Certificate" htmlFor="tls-cert" error={err.cert} hint="PEM (.pem, .crt), DER (.cer), or PFX/P12 with its key inside.">
          <Input id="tls-cert" name="cert" type="file" accept=".pem,.crt,.cer,.der,.pfx,.p12" invalid={!!err.cert} />
        </Field>
        <Field label="Private key" htmlFor="tls-key" error={err.key} optional hint="PEM (.key, .pem). Not needed for a PFX file, or when the key is in the certificate file.">
          <Input id="tls-key" name="key" type="file" accept=".key,.pem,.txt" invalid={!!err.key} />
        </Field>
        <Field label="Intermediate certificates" htmlFor="tls-chain" error={err.chain} optional hint="The CA's chain, if it isn't in the certificate file already.">
          <Input id="tls-chain" name="chain" type="file" accept=".pem,.crt,.cer,.der" invalid={!!err.chain} />
        </Field>
        <Field label="Password" htmlFor="tls-password" error={err.password} optional hint="For a PFX file or a password-protected key. The key is stored without it.">
          <Input id="tls-password" name="password" type="password" autoComplete="off" invalid={!!err.password} />
        </Field>
      </FormGrid>
      <div>
        <Button type="submit" pending={pending}>
          {pending ? "Checking…" : "Install certificate"}
        </Button>
      </div>
    </form>
  );
}

export function SelfSignedForm({ names, replacingInstalled }: { names: string[]; replacingInstalled: boolean }) {
  const [state, action, pending] = useActionState<FormState, FormData>(makeSelfSignedCertificate, null);
  const [confirm, dialog] = useConfirm();
  const formRef = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);
  useEffect(() => {
    confirmed.current = false;
  }, [state]);
  const err = state?.fieldErrors ?? {};
  return (
    <form
      ref={formRef}
      action={action}
      noValidate
      style={s.stack(space.md)}
      key={state?.values?.names ?? "names"}
      onSubmit={async (e) => {
        if (!replacingInstalled || confirmed.current) return;
        e.preventDefault();
        const ok = await confirm({
          title: "Replace the installed certificate?",
          detail:
            "The certificate you installed is deleted and browsers start warning again. Browsers that already visited the portal by name with the installed certificate may refuse a self-signed one on that name for up to 180 days, so use another name or the IP address meanwhile.",
          confirmLabel: "Replace it",
          danger: true,
        });
        if (!ok) return;
        confirmed.current = true;
        formRef.current?.requestSubmit();
      }}
    >
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      {state?.ok ? <Notice tone="ok">{state.ok}</Notice> : null}
      <Field label="Names and addresses" htmlFor="tls-names" error={err.names} hint="The host names and IP addresses people use to reach the portal, one per line. The first host name becomes the certificate's name.">
        <TextArea id="tls-names" name="names" rows={4} defaultValue={state?.values?.names ?? names.join("\n")} spellCheck={false} invalid={!!err.names} />
      </Field>
      <div>
        <Button type="submit" variant="secondary" pending={pending}>
          {pending ? "Making it…" : replacingInstalled ? "Go back to a self-signed certificate" : "Make a new self-signed certificate"}
        </Button>
      </div>
      {dialog}
    </form>
  );
}
