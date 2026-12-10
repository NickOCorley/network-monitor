"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import { backupNow, deleteDevice, forgetHostKey, forgetSshLogin, saveSshSettings, separateAddress, updateDevice, type FormState } from "@/app/(app)/actions";
import { DEVICE_KINDS } from "@/lib/kinds";
import { kindLabels } from "@/lib/format";
import { Button } from "@/components/interactive";
import { useConfirm } from "@/ui/dialog";
import { Checkbox, Field, FormGrid, Input, TextArea } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { Select, type SelectOption } from "@/ui/select";
import { color, s, space } from "@/ui/theme";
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

/** Splits one merged address back out into a device of its own. */
export function SeparateAddress({ id, ip, name }: { id: number; ip: string; name: string }) {
  const [confirm, dialog] = useConfirm();
  const [pending, start] = useTransition();
  return (
    <>
      <Button
        variant="ghost"
        pending={pending}
        style={{ minHeight: 30, padding: "2px 10px", fontSize: "0.82rem" }}
        onClick={async () => {
          const ok = await confirm({
            title: `Separate ${ip} from ${name}?`,
            detail: "It becomes a device of its own again, with its own checks and alerts. The monitor won't merge it automatically after this.",
            confirmLabel: "Separate",
          });
          if (ok) start(() => separateAddress(id));
        }}
      >
        {pending ? "Separating…" : "Separate"}
      </Button>
      {dialog}
    </>
  );
}

type SshSettings = { port: number; username: string; hasPassword: boolean; hasKey: boolean; hasEnable: boolean; backupEnabled: boolean; backupCommands: string };

const SAVED = "Saved. Leave empty to keep it.";

/** SSH login and configuration backup settings for one device. Secrets are never sent back to the page. */
export function SshSettingsForm({ id, ssh, defaultCommands }: { id: number; ssh: SshSettings; defaultCommands: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveSshSettings.bind(null, id), null);
  const [backup, setBackup] = useState(ssh.backupEnabled);
  const toast = useToast();
  useEffect(() => {
    if (state?.ok) toast({ tone: "ok", message: state.ok });
  }, [state, toast]);
  const err = state?.fieldErrors ?? {};
  const v = state?.values;
  return (
    <form action={action} noValidate style={s.stack(space.md)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      <FormGrid min={160}>
        <Field label="Username" htmlFor="ssh-username" error={err.username}>
          <Input id="ssh-username" name="username" defaultValue={v?.username ?? ssh.username} autoComplete="off" invalid={Boolean(err.username)} />
        </Field>
        <Field label="Password" htmlFor="ssh-password" error={err.password} hint={ssh.hasPassword ? SAVED : undefined} optional={ssh.hasKey}>
          <Input id="ssh-password" name="password" type="password" autoComplete="new-password" placeholder={ssh.hasPassword ? "••••••••" : undefined} invalid={Boolean(err.password)} />
        </Field>
        <Field label="Port" htmlFor="ssh-port" error={err.port}>
          <Input id="ssh-port" name="port" inputMode="numeric" defaultValue={v?.port ?? String(ssh.port)} invalid={Boolean(err.port)} />
        </Field>
      </FormGrid>
      <details>
        <summary style={{ cursor: "pointer", ...s.small, fontWeight: 650, color: color.link }}>Private key and enable password</summary>
        <div style={{ ...s.stack(space.md), marginTop: space.md }}>
          <Field label="Private key" htmlFor="ssh-key" optional error={err.privateKey} hint={ssh.hasKey ? SAVED : "OpenSSH or PEM format. Used instead of the password when set."}>
            <TextArea id="ssh-key" name="privateKey" rows={4} placeholder={ssh.hasKey ? "Saved key" : "-----BEGIN OPENSSH PRIVATE KEY-----"} style={{ fontFamily: "ui-monospace, monospace", fontSize: "0.8rem" }} invalid={Boolean(err.privateKey)} />
          </Field>
          <FormGrid min={200}>
            <Field label="Key passphrase" htmlFor="ssh-passphrase" optional>
              <Input id="ssh-passphrase" name="passphrase" type="password" autoComplete="off" />
            </Field>
            <Field label="Enable password" htmlFor="ssh-enable" optional hint={ssh.hasEnable ? SAVED : "For backups on Cisco-style CLIs. Empty uses the login password."}>
              <Input id="ssh-enable" name="enablePassword" type="password" autoComplete="off" placeholder={ssh.hasEnable ? "••••••••" : undefined} />
            </Field>
          </FormGrid>
        </div>
      </details>
      <label style={{ ...s.row(10), alignItems: "flex-start", cursor: "pointer" }}>
        <input type="checkbox" name="backupEnabled" checked={backup} onChange={(e) => setBackup(e.target.checked)} style={{ width: 18, height: 18, marginTop: 2, accentColor: color.accent }} />
        <span style={s.small}>
          <strong style={{ color: color.ink }}>Back up the configuration every day.</strong> A new version is saved only when something changed.
        </span>
      </label>
      {backup ? (
        <Field label="Commands" htmlFor="ssh-cmds" optional hint="One per line, run in order. Leave empty for the default shown.">
          <TextArea id="ssh-cmds" name="backupCommands" rows={3} defaultValue={v?.backupCommands ?? ssh.backupCommands} placeholder={defaultCommands} style={{ fontFamily: "ui-monospace, monospace", fontSize: "0.85rem" }} />
        </Field>
      ) : (
        <input type="hidden" name="backupCommands" value={ssh.backupCommands} />
      )}
      <div>
        <Button type="submit" pending={pending}>
          {pending ? "Saving…" : "Save SSH settings"}
        </Button>
      </div>
    </form>
  );
}

export function BackupNow({ id }: { id: number }) {
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <Button
      variant="secondary"
      pending={pending}
      onClick={() =>
        start(async () => {
          const r = await backupNow(id);
          toast(r?.ok ? { tone: "ok", message: r.ok } : { tone: "bad", message: r?.error ?? "Backup failed." });
        })
      }
    >
      {pending ? "Backing up…" : "Back up now"}
    </Button>
  );
}

export function ForgetHostKey({ id }: { id: number }) {
  const [confirm, dialog] = useConfirm();
  const [pending, start] = useTransition();
  return (
    <>
      <Button
        variant="ghost"
        pending={pending}
        style={{ minHeight: 30, padding: "2px 10px", fontSize: "0.82rem" }}
        onClick={async () => {
          const ok = await confirm({
            title: "Forget the saved host key?",
            detail: "The next connection trusts whatever key the device presents and saves it. Only do this if you know why the key changed (the device was replaced, reset or upgraded).",
            confirmLabel: "Forget key",
          });
          if (ok) start(() => forgetHostKey(id));
        }}
      >
        Forget
      </Button>
      {dialog}
    </>
  );
}

export function ForgetSshLogin({ id }: { id: number }) {
  const [confirm, dialog] = useConfirm();
  const [pending, start] = useTransition();
  return (
    <>
      <Button
        variant="ghost"
        pending={pending}
        onClick={async () => {
          const ok = await confirm({ title: "Remove the saved SSH login?", detail: "The username, password and key are deleted and backups stop. Saved configurations are kept.", confirmLabel: "Remove login", danger: true });
          if (ok) start(() => forgetSshLogin(id));
        }}
      >
        Remove login
      </Button>
      {dialog}
    </>
  );
}
