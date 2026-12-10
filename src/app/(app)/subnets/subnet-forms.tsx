"use client";

import { useActionState, useEffect, useRef, useTransition } from "react";
import { addSubnet, deleteSubnet, scanSubnetNow, setSubnetEnabled, setSubnetInterval, type FormState } from "@/app/(app)/actions";
import { intervalLabel, SCAN_INTERVALS } from "@/lib/format";
import { Button } from "@/components/interactive";
import { useConfirm } from "@/ui/dialog";
import { Field, FormGrid, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { Select } from "@/ui/select";
import { s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";

const intervalOptions = SCAN_INTERVALS.map((m) => ({ value: String(m), label: intervalLabel(m) }));

export function AddSubnetForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(addSubnet, null);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);
  const err = state?.fieldErrors ?? {};
  const v = state?.values ?? {};

  return (
    <form ref={formRef} action={action} noValidate style={s.stack(space.md)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      {state?.ok ? <Notice tone="ok">{state.ok}</Notice> : null}
      <FormGrid min={180} key={JSON.stringify(v)}>
        <Field label="Network (CIDR)" htmlFor="sn-cidr" error={err.cidr} hint="/20 to /32. A /24 takes about 10–30 seconds.">
          <Input id="sn-cidr" name="cidr" defaultValue={v.cidr} placeholder="10.10.20.0/24" inputMode="decimal" autoComplete="off" invalid={!!err.cidr} />
        </Field>
        <Field label="Name" htmlFor="sn-name" optional>
          <Input id="sn-name" name="name" defaultValue={v.name} placeholder="Servers" />
        </Field>
        <Field label="VLAN" htmlFor="sn-vlan" optional error={err.vlan}>
          <Input id="sn-vlan" name="vlan" defaultValue={v.vlan} inputMode="numeric" placeholder="20" invalid={!!err.vlan} />
        </Field>
        <Field label="Scan" htmlFor="sn-interval" error={err.interval}>
          <Select id="sn-interval" name="interval" label="Scan" defaultValue={v.interval ?? "30"} options={intervalOptions} invalid={!!err.interval} />
        </Field>
      </FormGrid>
      <div>
        <Button type="submit" pending={pending}>
          {pending ? "Adding…" : "Add subnet"}
        </Button>
      </div>
    </form>
  );
}

export function SubnetActions({ id, cidr, enabled, interval, scanning }: { id: number; cidr: string; enabled: boolean; interval: number; scanning: boolean }) {
  const [pending, start] = useTransition();
  const [confirm, dialog] = useConfirm();
  const toast = useToast();
  const small = { minHeight: 38, padding: "6px 14px", fontSize: "0.88rem" };

  return (
    <div style={{ ...s.row(space.sm), justifyContent: "flex-end" }}>
      <Select
        label={`Scan schedule for ${cidr}`}
        value={enabled ? String(interval) : "off"}
        options={[...intervalOptions, { value: "off", label: "Paused" }]}
        disabled={pending}
        onChange={(v) =>
          start(async () => {
            if (v === "off") await setSubnetEnabled(id, false);
            else {
              if (!enabled) await setSubnetEnabled(id, true);
              await setSubnetInterval(id, Number(v));
            }
          })
        }
        style={{ width: 170, minHeight: 38 }}
      />
      <Button
        variant="secondary"
        style={small}
        pending={pending || scanning}
        onClick={() =>
          start(async () => {
            await scanSubnetNow(id);
            toast({ tone: "info", message: `Scanning ${cidr}…` });
          })
        }
      >
        Scan now
      </Button>
      <Button
        variant="ghost"
        style={small}
        pending={pending}
        aria-label={`Remove ${cidr}`}
        onClick={async () => {
          const ok = await confirm({
            title: `Remove ${cidr}?`,
            detail: "It won't be swept for new devices any more. Devices already found in it stay on the Devices page and keep being monitored.",
            confirmLabel: "Remove subnet",
            danger: true,
          });
          if (ok) start(() => deleteSubnet(id));
        }}
      >
        Remove
      </Button>
      {dialog}
    </div>
  );
}
