"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { addSnmpProfile, deleteSnmpProfile, runJobNow, type FormState } from "@/app/(app)/actions";
import { Button } from "@/components/interactive";
import { useConfirm } from "@/ui/dialog";
import { Field, FormGrid, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { Select } from "@/ui/select";
import { s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";

const small = { minHeight: 38, padding: "6px 14px", fontSize: "0.88rem" };

export function RunJob({ name, label, requested }: { name: string; label: string; requested: boolean }) {
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <Button
      variant="secondary"
      style={small}
      pending={pending || requested}
      onClick={() =>
        start(async () => {
          await runJobNow(name);
          toast({ tone: "info", message: `${label} will start within a few seconds` });
        })
      }
    >
      {requested ? "Starting…" : "Run now"}
    </Button>
  );
}

export function DeleteProfile({ id, name }: { id: number; name: string }) {
  const [pending, start] = useTransition();
  const [confirm, dialog] = useConfirm();
  return (
    <>
      <Button
        variant="ghost"
        style={small}
        pending={pending}
        aria-label={`Delete profile ${name}`}
        onClick={async () => {
          const ok = await confirm({
            title: `Delete “${name}”?`,
            detail: "Devices using it stop being polled over SNMP until discovery finds another profile that works.",
            confirmLabel: "Delete profile",
            danger: true,
          });
          if (ok) start(() => deleteSnmpProfile(id));
        }}
      >
        Delete
      </Button>
      {dialog}
    </>
  );
}

export function AddProfileForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(addSnmpProfile, null);
  const [version, setVersion] = useState("2c");
  const [auth, setAuth] = useState("sha");
  const [priv, setPriv] = useState("aes");
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);
  const err = state?.fieldErrors ?? {};
  const v = state?.values ?? {};

  return (
    <form ref={formRef} action={action} noValidate style={s.stack(space.md)} key={JSON.stringify(v)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      {state?.ok ? <Notice tone="ok">{state.ok}</Notice> : null}
      <FormGrid min={170}>
        <Field label="Name" htmlFor="sp-name" error={err.name}>
          <Input id="sp-name" name="name" defaultValue={v.name} placeholder="Switches v2c" invalid={!!err.name} />
        </Field>
        <Field label="Version" htmlFor="sp-version" error={err.version}>
          <Select
            id="sp-version"
            name="version"
            label="Version"
            value={version}
            onChange={setVersion}
            options={[
              { value: "2c", label: "v2c (community)" },
              { value: "3", label: "v3 (user + keys)" },
              { value: "1", label: "v1 (community)" },
            ]}
          />
        </Field>
        <Field label="Priority" htmlFor="sp-priority" error={err.priority} hint="Lower is tried first.">
          <Input id="sp-priority" name="priority" inputMode="numeric" defaultValue={v.priority ?? "100"} invalid={!!err.priority} />
        </Field>
        <Field label="Port" htmlFor="sp-port" error={err.port}>
          <Input id="sp-port" name="port" inputMode="numeric" defaultValue={v.port ?? "161"} invalid={!!err.port} />
        </Field>
      </FormGrid>

      {version === "3" ? (
        <FormGrid min={170}>
          <Field label="User name" htmlFor="sp-user" error={err.username}>
            <Input id="sp-user" name="username" defaultValue={v.username} autoComplete="off" invalid={!!err.username} />
          </Field>
          <Field label="Authentication" htmlFor="sp-auth">
            <Select
              id="sp-auth"
              name="authProtocol"
              label="Authentication"
              value={auth}
              onChange={setAuth}
              options={[
                { value: "sha", label: "SHA-1" },
                { value: "sha256", label: "SHA-256" },
                { value: "sha512", label: "SHA-512" },
                { value: "md5", label: "MD5" },
                { value: "none", label: "None" },
              ]}
            />
          </Field>
          <Field label="Auth password" htmlFor="sp-authkey" error={err.authKey}>
            <Input id="sp-authkey" name="authKey" type="password" autoComplete="new-password" disabled={auth === "none"} invalid={!!err.authKey} />
          </Field>
          <Field label="Privacy" htmlFor="sp-priv" error={err.privProtocol}>
            <Select
              id="sp-priv"
              name="privProtocol"
              label="Privacy"
              value={priv}
              onChange={setPriv}
              invalid={!!err.privProtocol}
              options={[
                { value: "aes", label: "AES-128" },
                { value: "aes256b", label: "AES-256 (Blumenthal)" },
                { value: "aes256r", label: "AES-256 (Reeder, Cisco)" },
                { value: "des", label: "DES" },
                { value: "none", label: "None" },
              ]}
            />
          </Field>
          <Field label="Privacy password" htmlFor="sp-privkey" error={err.privKey}>
            <Input id="sp-privkey" name="privKey" type="password" autoComplete="new-password" disabled={priv === "none"} invalid={!!err.privKey} />
          </Field>
        </FormGrid>
      ) : (
        <FormGrid min={170}>
          <Field label="Community" htmlFor="sp-community" error={err.community}>
            <Input id="sp-community" name="community" type="password" autoComplete="off" invalid={!!err.community} />
          </Field>
        </FormGrid>
      )}

      <FormGrid min={170}>
        <Field label="Test against" htmlFor="sp-test" optional error={err.testIp} hint="An IP to try before saving, like your core switch.">
          <Input id="sp-test" name="testIp" defaultValue={v.testIp} inputMode="decimal" placeholder="10.10.0.2" invalid={!!err.testIp} />
        </Field>
      </FormGrid>
      <div>
        <Button type="submit" pending={pending}>
          {pending ? "Saving…" : "Save profile"}
        </Button>
      </div>
    </form>
  );
}
