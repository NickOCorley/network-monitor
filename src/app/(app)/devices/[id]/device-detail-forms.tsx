"use client";

import { useActionState, useEffect, useTransition } from "react";
import { deleteDevice, updateDevice, type FormState } from "@/app/(app)/actions";
import { DEVICE_KINDS } from "@/lib/kinds";
import { kindLabels } from "@/lib/format";
import { Button } from "@/components/interactive";
import { useConfirm } from "@/ui/dialog";
import { Checkbox, Field, FormGrid, Input, TextArea } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { Select, type SelectOption } from "@/ui/select";
import { s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";

type DeviceSettings = { id: number; name: string; kind: string; monitored: boolean; notes: string; snmpProfileId: string };

export function EditDevice({ device, profiles, placeholderName }: { device: DeviceSettings; profiles: SelectOption[]; placeholderName: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(updateDevice.bind(null, device.id), null);
  const toast = useToast();
  useEffect(() => {
    if (state?.ok) toast({ tone: "ok", message: state.ok });
  }, [state, toast]);

  return (
    <form action={action} noValidate style={s.stack(space.md)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      <FormGrid min={200}>
        <Field label="Display name" htmlFor="dev-name" optional hint="Leave empty to use the host name.">
          <Input id="dev-name" name="name" defaultValue={device.name} placeholder={placeholderName} />
        </Field>
        <Field label="Type" htmlFor="dev-kind">
          <Select
            id="dev-kind"
            name="kind"
            label="Type"
            defaultValue={device.kind}
            options={[{ value: "auto", label: "Detect automatically" }, ...DEVICE_KINDS.filter((k) => k !== "unknown").map((k) => ({ value: k, label: kindLabels[k]! }))]}
          />
        </Field>
        <Field label="SNMP profile" htmlFor="dev-snmp" hint={profiles.length ? undefined : "Add SNMP profiles on the Settings page."}>
          <Select id="dev-snmp" name="snmpProfileId" label="SNMP profile" defaultValue={device.snmpProfileId} options={[{ value: "auto", label: "Detect automatically" }, ...profiles]} />
        </Field>
      </FormGrid>
      <Field label="Notes" htmlFor="dev-notes" optional>
        <TextArea id="dev-notes" name="notes" rows={3} defaultValue={device.notes} placeholder="Owner, purpose, Hyper-V host, rack…" />
      </Field>
      <Checkbox name="monitored" defaultChecked={device.monitored} label="Monitor this device (check it every minute and flag it on the dashboard when it stops answering)" />
      <div>
        <Button type="submit" pending={pending}>
          {pending ? "Saving…" : "Save changes"}
        </Button>
      </div>
    </form>
  );
}

export function DeleteDevice({ id, name }: { id: number; name: string }) {
  const [confirm, dialog] = useConfirm();
  const [pending, start] = useTransition();
  return (
    <>
      <Button
        variant="secondary"
        pending={pending}
        onClick={async () => {
          const ok = await confirm({
            title: `Delete ${name}?`,
            detail: "Its history (response times, traffic, events) is deleted too. If it's still on the network, the next scan or sync adds it again as a new device. To keep it but stop checking it, turn off monitoring instead.",
            confirmLabel: "Delete device",
            danger: true,
          });
          if (ok) start(() => deleteDevice(id));
        }}
      >
        {pending ? "Deleting…" : "Delete"}
      </Button>
      {dialog}
    </>
  );
}
