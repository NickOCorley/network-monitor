"use client";

import Link from "next/link";
import { useActionState, useEffect, useState, useTransition, type CSSProperties, type ReactNode } from "react";
import { SSH_USE_LABELS, type SshUse } from "@/lib/ssh-uses";
import { backupNow, deleteDevice, forgetHostKey, forgetSshLogin, hypervNow, saveSshSettings, separateAddress, updateDevice, type FormState } from "@/app/(app)/actions";
import { DEVICE_KINDS } from "@/lib/kinds";
import { kindLabels } from "@/lib/format";
import { Button } from "@/components/interactive";
import { useConfirm } from "@/ui/dialog";
import { Checkbox, Field, FormGrid, Input, TextArea } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { Select, type SelectOption } from "@/ui/select";
import { color, mix, radius, s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";

type DeviceSettings = {
  id: number;
  name: string;
  kind: string;
  /** auto = follow the device-type rule. */
  monitor: "auto" | "always" | "never";
  /** What the device-type rule says for this device's type. */
  kindMonitored: boolean;
  kindLabel: string;
  notes: string;
  snmpProfileId: string;
};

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
        <Field
          label="Monitoring"
          htmlFor="dev-monitor"
          hint="Monitored devices are pinged every minute, polled over SNMP, and flagged when they stop answering. The device-type rule is in Settings → Monitored devices."
          style={{ gridColumn: "1 / -1" }}
        >
          <Select
            id="dev-monitor"
            name="monitor"
            label="Monitoring"
            defaultValue={device.monitor}
            options={[
              { value: "auto", label: `Follow the device-type rule (${device.kindLabel}: ${device.kindMonitored ? "monitored" : "not monitored, hidden"})` },
              { value: "always", label: "Always monitor" },
              { value: "never", label: "Never monitor" },
            ]}
          />
        </Field>
      </FormGrid>
      <Field label="Notes" htmlFor="dev-notes" optional>
        <TextArea id="dev-notes" name="notes" rows={3} defaultValue={device.notes} placeholder="Owner, purpose, Hyper-V host, rack…" />
      </Field>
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

type SshSettings = { port: number; username: string; hasPassword: boolean; hasKey: boolean; hasEnable: boolean; backupEnabled: boolean; backupCommands: string; hypervEnabled: boolean };

const SAVED = "Saved. Leave empty to keep it.";

const sectionLabel: CSSProperties = { ...s.eyebrow, color: color.muted, fontSize: "0.72rem", margin: 0 };
const mono = { fontFamily: "ui-monospace, monospace" } as const;

/** One thing the login is used for: a checkbox with a title and a line of explanation, and its own settings when on. */
function UseToggle({ name, checked, onChange, title, children, settings }: { name: string; checked: boolean; onChange: (on: boolean) => void; title: string; children: ReactNode; settings?: ReactNode }) {
  return (
    <div style={{ border: `1px solid ${checked ? mix(color.accentStrong, 35) : color.border}`, borderRadius: radius.md, background: checked ? color.accentSoft : "transparent", transition: "background 120ms, border-color 120ms" }}>
      <label style={{ display: "grid", gridTemplateColumns: "20px 1fr", gap: 10, alignItems: "start", padding: "12px 14px", cursor: "pointer" }}>
        <input type="checkbox" name={name} checked={checked} onChange={(e) => onChange(e.target.checked)} style={{ width: 18, height: 18, margin: "2px 0 0", accentColor: color.accent }} />
        <span style={s.stack(2)}>
          <strong style={{ color: color.ink, fontSize: "0.92rem" }}>{title}</strong>
          <span style={{ ...s.small, fontSize: "0.85rem" }}>{children}</span>
        </span>
      </label>
      {checked && settings ? <div style={{ ...s.stack(space.md), padding: "0 14px 14px 44px" }}>{settings}</div> : null}
    </div>
  );
}

/**
 * SSH login for one device, and what it's used for. Uses that fit the device's type come first; the
 * others wait under "More options" (still in the form, so saving never turns them off by accident).
 * Secrets are never sent back to the page.
 */
export function SshSettingsForm({ id, ssh, defaultCommands, uses }: { id: number; ssh: SshSettings; defaultCommands: string; uses: { primary: SshUse[]; other: SshUse[] } }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveSshSettings.bind(null, id), null);
  const [on, setOn] = useState<Record<SshUse, boolean>>({ backup: ssh.backupEnabled, hyperv: ssh.hypervEnabled });
  const toast = useToast();
  useEffect(() => {
    if (state?.ok) toast({ tone: "ok", message: state.ok });
  }, [state, toast]);
  const err = state?.fieldErrors ?? {};
  const v = state?.values;
  const set = (u: SshUse) => (value: boolean) => setOn((cur) => ({ ...cur, [u]: value }));

  const render = (u: SshUse) =>
    u === "backup" ? (
      <UseToggle
        key={u}
        name="backupEnabled"
        checked={on.backup}
        onChange={set("backup")}
        title="Back up the configuration every day"
        settings={
          <>
            <Field label="Commands" htmlFor="ssh-cmds" optional hint="One per line, run in order. Leave empty for the default shown.">
              <TextArea id="ssh-cmds" name="backupCommands" rows={3} defaultValue={v?.backupCommands ?? ssh.backupCommands} placeholder={defaultCommands} style={{ ...mono, fontSize: "0.85rem" }} />
            </Field>
            <Field label="Enable password" htmlFor="ssh-enable" optional hint={ssh.hasEnable ? SAVED : "For Cisco-style CLIs that ask for one. Empty uses the login password."}>
              <Input id="ssh-enable" name="enablePassword" type="password" autoComplete="off" placeholder={ssh.hasEnable ? "••••••••" : undefined} />
            </Field>
          </>
        }
      >
        Saves the running configuration, and a new version only when something changed.
      </UseToggle>
    ) : (
      <UseToggle key={u} name="hypervEnabled" checked={on.hyperv} onChange={set("hyperv")} title="List its Hyper-V virtual machines every 5 minutes">
        Needs the Windows OpenSSH server and a login in the host&apos;s Hyper-V Administrators group.{" "}
        <Link href="/settings/hyperv" style={{ color: color.link, fontWeight: 650 }}>
          Setup script and guide
        </Link>
      </UseToggle>
    );

  return (
    <form action={action} noValidate style={s.stack(space.lg)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      <section style={s.stack(space.md)} aria-label="Login">
        <h3 style={sectionLabel}>Login</h3>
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
        <details open={Boolean(err.privateKey)}>
          <summary style={{ cursor: "pointer", ...s.small, fontWeight: 650, color: color.link }}>{ssh.hasKey ? "Private key (saved)" : "Use a private key instead"}</summary>
          <div style={{ ...s.stack(space.md), marginTop: space.md }}>
            <Field label="Private key" htmlFor="ssh-key" optional error={err.privateKey} hint={ssh.hasKey ? SAVED : "OpenSSH or PEM format. Used instead of the password when set."}>
              <TextArea id="ssh-key" name="privateKey" rows={4} placeholder={ssh.hasKey ? "Saved key" : "-----BEGIN OPENSSH PRIVATE KEY-----"} style={{ ...mono, fontSize: "0.8rem" }} invalid={Boolean(err.privateKey)} />
            </Field>
            <Field label="Key passphrase" htmlFor="ssh-passphrase" optional>
              <Input id="ssh-passphrase" name="passphrase" type="password" autoComplete="off" />
            </Field>
          </div>
        </details>
      </section>

      {uses.primary.length ? (
        <section style={s.stack(space.sm)} aria-label="Use this login to">
          <h3 style={sectionLabel}>Use this login to</h3>
          {uses.primary.map(render)}
        </section>
      ) : null}
      {uses.other.length ? (
        <details>
          <summary style={{ cursor: "pointer", ...s.small, fontWeight: 650, color: color.link }}>
            {uses.primary.length ? "More options" : "Other uses"}: {uses.other.map((u) => SSH_USE_LABELS[u].toLowerCase()).join(", ")}
          </summary>
          <div style={{ ...s.stack(space.sm), marginTop: space.sm }}>
            <p style={{ ...s.small, fontSize: "0.85rem" }}>Not usual for this type of device. If the type is wrong, change it under Settings above.</p>
            {uses.other.map(render)}
          </div>
        </details>
      ) : null}
      {/* Commands survive while backups are off (the field isn't shown then). */}
      {on.backup ? null : <input type="hidden" name="backupCommands" value={ssh.backupCommands} />}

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

export function HypervNow({ id }: { id: number }) {
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <Button
      variant="secondary"
      pending={pending}
      onClick={() =>
        start(async () => {
          const r = await hypervNow(id);
          toast(r?.ok ? { tone: "ok", message: r.ok } : { tone: "bad", message: r?.error ?? "Couldn't list the VMs." });
        })
      }
    >
      {pending ? "Checking…" : "Refresh VMs"}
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
        style={{ minHeight: 30, padding: "2px 10px", fontSize: "0.82rem" }}
        onClick={async () => {
          const ok = await confirm({
            title: "Remove the saved SSH login?",
            detail: "The username, password and key are deleted, and backups and Hyper-V VM listing stop. Saved configurations are kept.",
            confirmLabel: "Remove login",
            danger: true,
          });
          if (ok) start(() => forgetSshLogin(id));
        }}
      >
        Remove
      </Button>
      {dialog}
    </>
  );
}
