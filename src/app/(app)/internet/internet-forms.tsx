"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { addInternetTarget, addRecommendedInternetTargets, checkInternetNow, deleteInternetTarget, setInternetTargetEnabled, type FormState } from "@/app/(app)/actions";
import { Button } from "@/components/interactive";
import { useConfirm } from "@/ui/dialog";
import { Field, FormGrid, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { Select } from "@/ui/select";
import { s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";

const small = { minHeight: 38, padding: "6px 14px", fontSize: "0.88rem" };

const kindOptions = [
  { value: "ping", label: "Ping" },
  { value: "dns", label: "DNS lookup" },
  { value: "http", label: "HTTPS request" },
];
const roleOptions = [
  { value: "internet", label: "On the internet" },
  { value: "local", label: "Local network (firewall, router)" },
];

const hostField: Record<string, { label: string; hint: string; placeholder: string }> = {
  ping: { label: "Address", hint: "IP address or host name.", placeholder: "1.1.1.1" },
  dns: { label: "DNS server", hint: "Leave empty to use the system's DNS (what your computers use).", placeholder: "1.1.1.1" },
  http: { label: "Web address", hint: "Any reply counts as reachable, even an error page.", placeholder: "https://www.cloudflare.com/cdn-cgi/trace" },
};

export function AddTargetForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(addInternetTarget, null);
  const formRef = useRef<HTMLFormElement>(null);
  const v = state?.values ?? {};
  const [kind, setKind] = useState(v.kind ?? "ping");
  useEffect(() => {
    if (state?.ok) {
      formRef.current?.reset();
      setKind("ping");
    }
  }, [state]);
  const err = state?.fieldErrors ?? {};
  const h = hostField[kind] ?? hostField.ping!;

  return (
    <form ref={formRef} action={action} noValidate style={s.stack(space.md)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      {state?.ok ? <Notice tone="ok">{state.ok}</Notice> : null}
      <FormGrid min={190} key={JSON.stringify(v)}>
        <Field label="Name" htmlFor="it-name" error={err.name}>
          <Input id="it-name" name="name" defaultValue={v.name} placeholder="OpenDNS" autoComplete="off" invalid={!!err.name} />
        </Field>
        <Field label="Check" htmlFor="it-kind" error={err.kind}>
          <Select id="it-kind" name="kind" label="Check" defaultValue={kind} options={kindOptions} onChange={setKind} invalid={!!err.kind} />
        </Field>
        <Field label={h.label} htmlFor="it-host" hint={h.hint} error={err.host} optional={kind === "dns"}>
          <Input id="it-host" name="host" defaultValue={v.host} placeholder={h.placeholder} autoComplete="off" spellCheck={false} invalid={!!err.host} />
        </Field>
        {kind === "dns" ? (
          <Field label="Name to look up" htmlFor="it-query" error={err.query}>
            <Input id="it-query" name="query" defaultValue={v.query ?? "www.google.com"} autoComplete="off" spellCheck={false} invalid={!!err.query} />
          </Field>
        ) : null}
        <Field label="Where it is" htmlFor="it-role" hint="Local checks tell an ISP outage from a local problem." error={err.role}>
          <Select id="it-role" name="role" label="Where it is" defaultValue={v.role ?? "internet"} options={roleOptions} invalid={!!err.role} />
        </Field>
      </FormGrid>
      <div>
        <Button type="submit" pending={pending}>
          {pending ? "Adding…" : "Add check"}
        </Button>
      </div>
    </form>
  );
}

export function TargetActions({ id, name, enabled }: { id: number; name: string; enabled: boolean }) {
  const [pending, start] = useTransition();
  const [confirm, dialog] = useConfirm();
  return (
    <div style={{ ...s.row(space.sm), justifyContent: "flex-end", flexWrap: "nowrap" }}>
      <Button variant="secondary" style={small} pending={pending} aria-label={`${enabled ? "Pause" : "Resume"} ${name}`} onClick={() => start(() => setInternetTargetEnabled(id, !enabled))}>
        {enabled ? "Pause" : "Resume"}
      </Button>
      <Button
        variant="ghost"
        style={small}
        pending={pending}
        aria-label={`Remove ${name}`}
        onClick={async () => {
          const ok = await confirm({ title: `Remove ${name}?`, detail: "Its response-time history is deleted with it. Past outages stay on the list.", confirmLabel: "Remove check", danger: true });
          if (ok) start(() => deleteInternetTarget(id));
        }}
      >
        Remove
      </Button>
      {dialog}
    </div>
  );
}

export function CheckNow() {
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <Button
      variant="secondary"
      style={small}
      pending={pending}
      onClick={() =>
        start(async () => {
          await checkInternetNow();
          toast({ tone: "info", message: "Checking now. Results appear within a few seconds." });
        })
      }
    >
      Check now
    </Button>
  );
}

export function AddRecommended({ label = "Add the recommended checks" }: { label?: string }) {
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <Button
      variant="secondary"
      pending={pending}
      onClick={() =>
        start(async () => {
          const r = await addRecommendedInternetTargets();
          if (r?.ok) toast({ tone: "ok", message: r.ok });
        })
      }
    >
      {label}
    </Button>
  );
}
