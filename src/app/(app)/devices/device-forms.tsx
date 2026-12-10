"use client";

import { useActionState, useEffect, useRef, useTransition } from "react";
import { addDevice, removeStaleDevices, type FormState } from "@/app/(app)/actions";
import { Button } from "@/components/interactive";
import { useConfirm } from "@/ui/dialog";
import { Field, FormGrid, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";

export function AddDeviceForm() {
  const [state, action, pending] = useActionState<FormState, FormData>(addDevice, null);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);
  const err = state?.fieldErrors ?? {};
  const v = state?.values ?? {};
  return (
    <form ref={formRef} action={action} noValidate style={s.stack(space.md)}>
      <p style={s.small}>For devices outside the subnets you sweep, or ones that only answer on a port we don&apos;t probe.</p>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      {state?.ok ? <Notice tone="ok">{state.ok}</Notice> : null}
      <FormGrid min={180} key={JSON.stringify(v)}>
        <Field label="IP address" htmlFor="add-ip" error={err.ip}>
          <Input id="add-ip" name="ip" defaultValue={v.ip} inputMode="decimal" placeholder="10.10.20.15" invalid={!!err.ip} />
        </Field>
        <Field label="Name" htmlFor="add-name" optional>
          <Input id="add-name" name="name" defaultValue={v.name} placeholder="SQL01" />
        </Field>
      </FormGrid>
      <div>
        <Button type="submit" pending={pending}>
          {pending ? "Adding…" : "Add device"}
        </Button>
      </div>
    </form>
  );
}

export function RemoveStale({ count }: { count: number }) {
  const [confirm, dialog] = useConfirm();
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <div style={s.stack(space.md)}>
      <p style={s.small}>
        Servers you&apos;ve retired stay in the list as &ldquo;down&rdquo; until you remove them. {count === 0 ? "Nothing has been missing for 14 days or more." : `${count} device${count === 1 ? " hasn't" : "s haven't"} answered in 14 days or more.`}
      </p>
      <div>
        <Button
          variant="secondary"
          disabled={count === 0 || pending}
          onClick={async () => {
            const ok = await confirm({
              title: `Delete ${count} stale device${count === 1 ? "" : "s"}?`,
              detail: "Devices not seen for 14 days or more are removed with their history. If one comes back, the next scan or sync adds it again as a new device.",
              confirmLabel: "Delete",
              danger: true,
            });
            if (!ok) return;
            start(async () => {
              const n = await removeStaleDevices(14);
              toast({ tone: "ok", message: `${n} device${n === 1 ? "" : "s"} deleted` });
            });
          }}
        >
          {pending ? "Deleting…" : "Delete devices not seen in 14+ days"}
        </Button>
      </div>
      {dialog}
    </div>
  );
}
