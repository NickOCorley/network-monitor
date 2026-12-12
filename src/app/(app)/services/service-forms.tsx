"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import type { ServiceKind } from "@/db/schema";
import { Button } from "@/components/interactive";
import { INTERVAL_OPTIONS, SERVICE_KINDS } from "@/lib/service-options";
import { Modal, useConfirm } from "@/ui/dialog";
import { Checkbox, Field, FormGrid, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { Select } from "@/ui/select";
import { s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";
import type { FormState } from "../actions";
import { addDomainControllerChecks, checkServiceNow, deleteServiceCheck, saveServiceCheck, scanCertificatesNow, scanDeviceCertificatesNow, setServiceCheckEnabled } from "./actions";

const small = { minHeight: 38, padding: "6px 14px", fontSize: "0.88rem" };

export type ServiceView = {
  id: number;
  deviceId: number | null;
  name: string;
  kind: ServiceKind;
  target: string;
  port: number | null;
  query: string;
  expect: string;
  statuses: string;
  verifyTls: boolean;
  intervalSec: number;
  enabled: boolean;
};

type DeviceOption = { value: string; label: string };

/**
 * Adds or edits a check. On a device's page the device is fixed and its address is the default
 * target; on the Services page a device can be picked, or none for an outside service.
 */
export function ServiceForm({ check, device, devices, onDone }: { check?: ServiceView; device?: { id: number; ip: string; name: string }; devices?: DeviceOption[]; onDone?: () => void }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveServiceCheck, null);
  const formRef = useRef<HTMLFormElement>(null);
  const v = state?.values ?? {};
  const [kind, setKind] = useState<ServiceKind>((v.kind as ServiceKind) ?? check?.kind ?? "http");
  const [deviceId, setDeviceId] = useState(v.deviceId ?? String(check?.deviceId ?? device?.id ?? ""));
  const toast = useToast();

  useEffect(() => {
    if (!state?.ok) return;
    if (onDone) {
      toast({ tone: state.error ? "warn" : "ok", message: state.error ? `${state.ok} ${state.error}` : state.ok, duration: state.error ? 8000 : 5000 });
      onDone();
    } else {
      formRef.current?.reset();
    }
  }, [state, onDone, toast]);

  const err = state?.fieldErrors ?? {};
  const val = (k: keyof ServiceView, fallback = "") => v[k] ?? (check ? String(check[k] ?? "") : fallback);
  const deviceIp = device?.ip ?? (deviceId ? devices?.find((d) => d.value === deviceId)?.label.match(/\(([\d.]+)\)$/)?.[1] : undefined);
  const hostHint = deviceIp ? `Leave empty to use the device's address (${deviceIp}).` : "IP address or host name.";
  const p = check?.id ?? "new";

  return (
    <form ref={formRef} action={action} noValidate style={s.stack(space.md)}>
      {state?.error && !state.ok ? <Notice tone="bad">{state.error}</Notice> : null}
      {state?.ok && !onDone ? <Notice tone={state.error ? "warn" : "ok"}>{state.error ? `${state.ok} ${state.error}` : state.ok}</Notice> : null}
      {check ? <input type="hidden" name="id" value={check.id} /> : null}
      {device ? <input type="hidden" name="deviceId" value={device.id} /> : null}
      <FormGrid min={200} key={JSON.stringify(v)}>
        <Field label="What to check" htmlFor={`sc-kind-${p}`} hint={SERVICE_KINDS.find((k) => k.value === kind)?.hint} error={err.kind}>
          <Select id={`sc-kind-${p}`} name="kind" label="What to check" defaultValue={kind} options={SERVICE_KINDS.map(({ value, label }) => ({ value, label }))} onChange={(k) => setKind(k as ServiceKind)} invalid={!!err.kind} />
        </Field>
        {devices && !device ? (
          <Field label="Device" htmlFor={`sc-dev-${p}`} hint="Where the service runs: its page shows the check, and notifications filter on its type." optional>
            <Select id={`sc-dev-${p}`} name="deviceId" label="Device" defaultValue={deviceId} placeholder="None (outside service)" options={devices} onChange={setDeviceId} />
          </Field>
        ) : null}

        {kind === "http" ? (
          <Field label="Web address" htmlFor={`sc-target-${p}`} hint="Redirects are followed." error={err.target}>
            <Input id={`sc-target-${p}`} name="target" defaultValue={val("target", deviceIp ? `https://${deviceIp}/` : "")} placeholder="https://intranet.example.local/" autoComplete="off" spellCheck={false} invalid={!!err.target} />
          </Field>
        ) : (
          <Field label={kind === "dns" ? "DNS server" : kind === "ldap" ? "Domain controller" : "Address"} htmlFor={`sc-target-${p}`} hint={hostHint} error={err.target} optional={Boolean(deviceIp || deviceId)}>
            <Input id={`sc-target-${p}`} name="target" defaultValue={val("target")} placeholder={deviceIp ?? (kind === "ldap" ? "dc01.corp.example.com" : "10.0.0.10")} autoComplete="off" spellCheck={false} invalid={!!err.target} />
          </Field>
        )}

        {kind === "tcp" ? (
          <Field label="Port" htmlFor={`sc-port-${p}`} hint="3389 Remote Desktop, 1433 SQL Server, 25 SMTP, 445 file shares." error={err.port}>
            <Input id={`sc-port-${p}`} name="port" inputMode="numeric" defaultValue={val("port")} placeholder="3389" autoComplete="off" invalid={!!err.port} />
          </Field>
        ) : null}
        {kind === "ldap" ? (
          <Field label="Connection" htmlFor={`sc-port-${p}`}>
            <Select
              id={`sc-port-${p}`}
              name="port"
              label="Connection"
              defaultValue={val("port", "389")}
              options={[
                { value: "389", label: "LDAP (389)" },
                { value: "636", label: "LDAPS (636)" },
              ]}
            />
          </Field>
        ) : null}
        {kind === "dns" ? (
          <>
            <Field label="Name to look up" htmlFor={`sc-query-${p}`} error={err.query}>
              <Input id={`sc-query-${p}`} name="query" defaultValue={val("query")} placeholder="dc01.corp.example.com" autoComplete="off" spellCheck={false} invalid={!!err.query} />
            </Field>
            <Field label="Expected address" htmlFor={`sc-expect-${p}`} hint="Fail when the answer doesn't include it." error={err.expect} optional>
              <Input id={`sc-expect-${p}`} name="expect" defaultValue={val("expect")} placeholder="10.0.0.10" autoComplete="off" spellCheck={false} invalid={!!err.expect} />
            </Field>
          </>
        ) : null}
        {kind === "http" ? (
          <>
            <Field label="Text on the page" htmlFor={`sc-expect-${p}`} hint="Fail when the page doesn't contain it (not case-sensitive)." optional>
              <Input id={`sc-expect-${p}`} name="expect" defaultValue={val("expect")} placeholder="Sign in" autoComplete="off" />
            </Field>
            <Field label="Working status codes" htmlFor={`sc-status-${p}`} hint="Codes and ranges. Add 401 for pages behind a login prompt." error={err.statuses}>
              <Input id={`sc-status-${p}`} name="statuses" defaultValue={val("statuses", "200-399")} autoComplete="off" spellCheck={false} invalid={!!err.statuses} />
            </Field>
          </>
        ) : null}

        <Field label="Name" htmlFor={`sc-name-${p}`} hint="Leave empty to name it from what it checks." optional>
          <Input id={`sc-name-${p}`} name="name" defaultValue={val("name")} placeholder={kind === "tcp" ? "Remote Desktop" : kind === "dns" ? "DNS" : kind === "ldap" ? "Domain controller" : "Intranet"} autoComplete="off" />
        </Field>
        <Field label="How often" htmlFor={`sc-int-${p}`} error={err.intervalSec}>
          <Select id={`sc-int-${p}`} name="intervalSec" label="How often" defaultValue={val("intervalSec", "60")} options={INTERVAL_OPTIONS} invalid={!!err.intervalSec} />
        </Field>
      </FormGrid>
      {kind === "http" || kind === "ldap" ? (
        <Checkbox name="verifyTls" defaultChecked={v.verifyTls ? v.verifyTls === "on" : (check?.verifyTls ?? false)} label="Fail when the certificate isn't trusted (leave off for self-signed internal certificates)" />
      ) : null}
      <div style={s.row(space.sm)}>
        <Button type="submit" pending={pending}>
          {pending ? "Checking…" : check ? "Save and check" : "Add and check"}
        </Button>
        {onDone ? (
          <Button type="button" variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  );
}

export function ServiceActions({ check, devices }: { check: ServiceView; devices?: DeviceOption[] }) {
  const [pending, start] = useTransition();
  const [checking, startCheck] = useTransition();
  const [editing, setEditing] = useState(false);
  const [confirm, dialog] = useConfirm();
  const toast = useToast();
  return (
    <div style={{ ...s.row(space.sm), justifyContent: "flex-end", flexWrap: "nowrap" }}>
      {check.enabled ? (
        <Button
          variant="secondary"
          style={small}
          pending={checking}
          aria-label={`Check ${check.name} now`}
          onClick={() =>
            startCheck(async () => {
              const r = await checkServiceNow(check.id);
              toast({ tone: r?.ok ? "ok" : "bad", message: r?.ok ?? r?.error ?? "Checked" });
            })
          }
        >
          Check now
        </Button>
      ) : null}
      <Button variant="secondary" style={small} aria-label={`Edit ${check.name}`} onClick={() => setEditing(true)}>
        Edit
      </Button>
      <Button variant="ghost" style={small} pending={pending} aria-label={`${check.enabled ? "Pause" : "Resume"} ${check.name}`} onClick={() => start(() => setServiceCheckEnabled(check.id, !check.enabled))}>
        {check.enabled ? "Pause" : "Resume"}
      </Button>
      <Button
        variant="ghost"
        style={small}
        pending={pending}
        aria-label={`Remove ${check.name}`}
        onClick={async () => {
          const ok = await confirm({ title: `Remove ${check.name}?`, detail: "Its history is deleted with it. Past events stay in the event log.", confirmLabel: "Remove check", danger: true });
          if (ok) start(() => deleteServiceCheck(check.id));
        }}
      >
        Remove
      </Button>
      {editing ? (
        <Modal title={`Edit ${check.name}`} onClose={() => setEditing(false)} width={680}>
          <ServiceForm check={check} devices={devices} onDone={() => setEditing(false)} />
        </Modal>
      ) : null}
      {dialog}
    </div>
  );
}

/** A modal "Add a check" for a device's page. */
export function AddDeviceService({ device }: { device: { id: number; ip: string; name: string } }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" style={small} onClick={() => setOpen(true)}>
        Add a check
      </Button>
      {open ? (
        <Modal title={`Add a check on ${device.name}`} onClose={() => setOpen(false)} width={680}>
          <ServiceForm device={device} onDone={() => setOpen(false)} />
        </Modal>
      ) : null}
    </>
  );
}

export function AddDomainControllers() {
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <Button
      variant="secondary"
      pending={pending}
      onClick={() =>
        start(async () => {
          const r = await addDomainControllerChecks();
          toast({ tone: r?.ok ? "ok" : "bad", message: r?.ok ?? r?.error ?? "Done" });
        })
      }
    >
      {pending ? "Looking up domain controllers…" : "Check every domain controller"}
    </Button>
  );
}

/** "Scan now" for the certificate scan: the whole network, or one device. */
export function ScanCertificates({ deviceId }: { deviceId?: number }) {
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <Button
      variant="secondary"
      style={small}
      pending={pending}
      onClick={() =>
        start(async () => {
          const r = deviceId ? await scanDeviceCertificatesNow(deviceId) : await scanCertificatesNow();
          toast({ tone: r?.ok ? "ok" : "warn", message: r?.ok ?? r?.error ?? "Done" });
        })
      }
    >
      {pending ? "Scanning…" : "Scan now"}
    </Button>
  );
}
