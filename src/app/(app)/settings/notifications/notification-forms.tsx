"use client";

import { createContext, useActionState, useContext, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { deleteNotificationChannel, saveNotificationChannel, setNotificationChannelEnabled, testNotificationChannel, type FormState } from "@/app/(app)/actions";
import { Button } from "@/components/interactive";
import type { ChannelFormat, EventType } from "@/db/schema";
import { kindLabels } from "@/lib/format";
import { DEVICE_KINDS, type DeviceKind } from "@/lib/kinds";
import { CHANNEL_TYPES, FORMAT_OPTIONS, GROUP_OPTIONS, KIND_MODE_OPTIONS, SEVERITY_OPTIONS, TAG_MODE_OPTIONS, type KindMode } from "@/lib/notify-options";
import { Modal, useConfirm } from "@/ui/dialog";
import { Checkbox, Field, FormGrid, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { Select } from "@/ui/select";
import { color, s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";
import { SettingsSectionForm, type FieldState } from "../settings-section";

const small = { minHeight: 38, padding: "6px 14px", fontSize: "0.88rem" };

/** A channel as the browser sees it: the webhook URL stays on the server, only its host is shown. */
export type ChannelView = {
  id: number;
  name: string;
  kind: "email" | "webhook";
  recipients: string;
  /** "https://host/…" for webhooks. */
  target: string;
  format: ChannelFormat;
  types: EventType[];
  minSeverity: "info" | "warn" | "bad";
  groupSec: number;
  kindMode: KindMode;
  deviceKinds: DeviceKind[];
  tagMode: KindMode;
  tags: string[];
  enabled: boolean;
};

const kindOptions = [
  { value: "email", label: "Email" },
  { value: "webhook", label: "Webhook (Teams, Slack, Discord, ntfy…)" },
];

const DEFAULT_TYPES: EventType[] = ["down", "up", "health", "interface", "service", "certificate", "address", "job"];
/** New destinations leave out devices that come and go as people do: workstations and phones. */
const DEFAULT_EXCLUDED: DeviceKind[] = ["workstation", "phone"];

/** The email server, for the forms on this page: whether it's set up, and its fields for the setup dialog. */
type EmailServer = { configured: boolean; summary: string; fields: FieldState[] };
const EmailServerContext = createContext<EmailServer>({ configured: true, summary: "", fields: [] });

export function EmailServerProvider({ value, children }: { value: EmailServer; children: ReactNode }) {
  return <EmailServerContext.Provider value={value}>{children}</EmailServerContext.Provider>;
}

/** The SMTP settings in a dialog. `setup`: opened while adding an email destination. */
export function EmailServerModal({ onClose, setup }: { onClose: () => void; setup?: boolean }) {
  const { fields } = useContext(EmailServerContext);
  const toast = useToast();
  return (
    <Modal
      title={setup ? "Set up the email server first" : "Email server"}
      description={
        setup
          ? "Email destinations send through your mail server. Enter it here and test the connection; you'll go back to the destination after."
          : "The mail server email notifications are sent through: Exchange, a Microsoft 365 SMTP relay connector, or any relay that accepts mail from this server. Webhooks don't need it."
      }
      onClose={onClose}
      width={680}
    >
      <SettingsSectionForm
        section="notify"
        fields={fields}
        testLabel="Save and test connection"
        onSaved={(intent, message) => {
          // A test result stays in view to be read, unless this was opened on the way to adding an email destination.
          if (intent === "test" && !setup) return;
          toast({ tone: "ok", message });
          onClose();
        }}
      />
    </Modal>
  );
}

/** The buttons above the list of destinations. */
export function NotificationToolbar() {
  const [adding, setAdding] = useState(false);
  const [server, setServer] = useState(false);
  const email = useContext(EmailServerContext);
  return (
    <div style={s.row(space.sm)}>
      <Button variant="secondary" style={small} onClick={() => setServer(true)}>
        Email server{email.configured ? "" : " (not set up)"}
      </Button>
      <Button style={small} onClick={() => setAdding(true)}>
        Add destination
      </Button>
      {server ? <EmailServerModal onClose={() => setServer(false)} /> : null}
      {adding ? (
        <Modal title="Add a destination" onClose={() => setAdding(false)} width={680}>
          <ChannelForm onDone={() => setAdding(false)} />
        </Modal>
      ) : null}
    </div>
  );
}

/** Adds a destination, or edits one (`channel`). */
export function ChannelForm({ channel, onDone }: { channel?: ChannelView; onDone?: () => void }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveNotificationChannel.bind(null, channel?.id ?? null), null);
  const formRef = useRef<HTMLFormElement>(null);
  const toast = useToast();
  const v = state?.values ?? {};
  const [kind, setKind] = useState<string>(channel?.kind ?? v.kind ?? "email");
  const [format, setFormat] = useState<string>(channel?.format ?? v.format ?? "teams");
  const [kindMode, setKindMode] = useState<KindMode>(channel?.kindMode ?? "except");
  const [tagMode, setTagMode] = useState<KindMode>(channel?.tagMode ?? "all");
  const email = useContext(EmailServerContext);
  const [smtpOpen, setSmtpOpen] = useState(false);
  const pickKind = (k: string) => {
    setKind(k);
    // Picking email before there's a server to send it through asks for one straight away.
    if (k === "email" && !email.configured) setSmtpOpen(true);
  };

  useEffect(() => {
    if (!state?.ok) return;
    toast({ tone: "ok", message: state.ok });
    if (onDone) onDone();
    else {
      formRef.current?.reset();
      setKind("email");
      setFormat("teams");
      setKindMode("except");
      setTagMode("all");
    }
  }, [state, toast, onDone]);

  const err = state?.fieldErrors ?? {};
  const id = (name: string) => `ch-${channel?.id ?? "new"}-${name}`;
  const types = v.types !== undefined ? (v.types.split(",").filter(Boolean) as EventType[]) : (channel?.types ?? DEFAULT_TYPES);
  const deviceKinds = v.deviceKinds !== undefined ? (v.deviceKinds.split(",").filter(Boolean) as DeviceKind[]) : channel?.kindMode === "all" ? DEFAULT_EXCLUDED : (channel?.deviceKinds ?? DEFAULT_EXCLUDED);
  const formatHint = FORMAT_OPTIONS.find((o) => o.value === format)?.hint;

  return (
    <form ref={formRef} action={action} noValidate style={s.stack(space.lg)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      {kind === "email" && !email.configured ? (
        <Notice
          tone="warn"
          title="No email server yet"
          action={
            <Button type="button" variant="secondary" style={small} onClick={() => setSmtpOpen(true)}>
              Set it up
            </Button>
          }
        >
          You can add this now, but nothing is sent until the email server is set up.
        </Notice>
      ) : null}
      {smtpOpen ? <EmailServerModal setup onClose={() => setSmtpOpen(false)} /> : null}
      <div key={JSON.stringify(v)} style={s.stack(space.lg)}>
        <FormGrid min={220}>
          {channel ? null : (
            <Field label="Send by" htmlFor={id("kind")} error={err.kind}>
              <Select id={id("kind")} name="kind" label="Send by" value={kind} onChange={pickKind} options={kindOptions} invalid={!!err.kind} />
            </Field>
          )}
          <Field label="Name" htmlFor={id("name")} error={err.name}>
            <Input id={id("name")} name="name" defaultValue={v.name ?? channel?.name} placeholder={kind === "email" ? "IT team" : "Teams: #network"} autoComplete="off" invalid={!!err.name} />
          </Field>

          {kind === "email" ? (
            <Field
              label="Email addresses"
              htmlFor={id("recipients")}
              hint="Comma separated. A distribution group works well."
              error={err.recipients}
              style={{ gridColumn: "1 / -1" }}
            >
              <Input
                id={id("recipients")}
                name="recipients"
                defaultValue={v.recipients ?? channel?.recipients}
                placeholder="it@corp.example.com, oncall@corp.example.com"
                autoComplete="off"
                spellCheck={false}
                invalid={!!err.recipients}
              />
            </Field>
          ) : (
            <>
              <Field label="Format" htmlFor={id("format")} error={err.format}>
                <Select id={id("format")} name="format" label="Format" value={format} onChange={setFormat} options={FORMAT_OPTIONS.map(({ value, label }) => ({ value, label }))} invalid={!!err.format} />
              </Field>
              <Field
                label="Webhook URL"
                htmlFor={id("url")}
                hint={[formatHint, channel ? `Saved: ${channel.target} Leave blank to keep it.` : null].filter(Boolean).join(" ")}
                error={err.url}
                style={{ gridColumn: "1 / -1" }}
              >
                <Input id={id("url")} name="url" type="url" placeholder={channel ? "Leave blank to keep the saved URL" : "https://…"} autoComplete="off" spellCheck={false} invalid={!!err.url} />
              </Field>
            </>
          )}
        </FormGrid>

        <fieldset style={{ margin: 0, padding: 0, border: 0, minWidth: 0 }}>
          <legend style={{ padding: 0, marginBottom: 4, fontSize: "0.92rem", fontWeight: 650, color: color.ink }}>What to send</legend>
          <div style={s.grid(260, 0)}>
            {CHANNEL_TYPES.map((t) => (
              <Checkbox
                key={t.value}
                name="types"
                value={t.value}
                defaultChecked={types.includes(t.value)}
                label={
                  <span style={s.stack(0)}>
                    <span>{t.label}</span>
                    <span style={{ ...s.small, fontSize: "0.8rem" }}>{t.hint}</span>
                  </span>
                }
              />
            ))}
          </div>
          {err.types ? <p style={{ fontSize: "0.875rem", color: color.bad, fontWeight: 550, margin: "4px 0 0" }}>{err.types}</p> : null}
        </fieldset>

        <fieldset style={{ margin: 0, padding: 0, border: 0, minWidth: 0, ...s.stack(space.sm) }}>
          <legend style={{ padding: 0, marginBottom: 4, fontSize: "0.92rem", fontWeight: 650, color: color.ink }}>Which devices</legend>
          <FormGrid min={220}>
            <Field
              label="Device types"
              htmlFor={id("kindMode")}
              hint="By the type on each device's page. Internet outages and background jobs aren't about a device, so they're always sent."
              error={err.kindMode}
            >
              <Select id={id("kindMode")} name="kindMode" label="Device types" value={kindMode} onChange={(x) => setKindMode(x as KindMode)} options={KIND_MODE_OPTIONS} invalid={!!err.kindMode} />
            </Field>
          </FormGrid>
          {/* Hidden rather than removed while "All devices" is picked, so switching back keeps the ticks. */}
          <div style={kindMode === "all" ? { display: "none" } : s.stack(0)}>
            <div style={s.grid(190, 0)}>
              {DEVICE_KINDS.map((k) => (
                <Checkbox key={k} name="deviceKinds" value={k} defaultChecked={deviceKinds.includes(k)} label={kindLabels[k] ?? k} />
              ))}
            </div>
            {err.deviceKinds ? <p style={{ fontSize: "0.875rem", color: color.bad, fontWeight: 550, margin: "4px 0 0" }}>{err.deviceKinds}</p> : null}
          </div>
          <FormGrid min={220}>
            <Field label="Device tags" htmlFor={id("tagMode")} hint="Tags are set on each device's page, or for many at once on the Devices page." error={err.tagMode}>
              <Select id={id("tagMode")} name="tagMode" label="Device tags" value={tagMode} onChange={(x) => setTagMode(x as KindMode)} options={TAG_MODE_OPTIONS} invalid={!!err.tagMode} />
            </Field>
            <Field label="Tags" htmlFor={id("tags")} hint="Separate with commas. A device with any of them counts." error={err.tags} style={tagMode === "all" ? { display: "none" } : undefined}>
              <Input id={id("tags")} name="tags" defaultValue={v.tags ?? channel?.tags.join(", ") ?? ""} placeholder="Critical, Building A" autoComplete="off" invalid={!!err.tags} />
            </Field>
          </FormGrid>
        </fieldset>

        <FormGrid min={220}>
          <Field label="Which ones" htmlFor={id("minSeverity")} hint="Problems only leaves out recoveries (“back up”, “working again”) and routine changes." error={err.minSeverity}>
            <Select
              id={id("minSeverity")}
              name="minSeverity"
              label="Which ones"
              defaultValue={v.minSeverity ?? channel?.minSeverity ?? "info"}
              options={SEVERITY_OPTIONS.map(({ value, label }) => ({ value, label }))}
              invalid={!!err.minSeverity}
            />
          </Field>
          <Field label="When" htmlFor={id("groupSec")} hint="Grouping turns a burst, like a switch and everything behind it going down, into one message." error={err.groupSec}>
            <Select
              id={id("groupSec")}
              name="groupSec"
              label="When"
              defaultValue={v.groupSec ?? String(channel?.groupSec ?? 60)}
              options={GROUP_OPTIONS.map(({ value, label }) => ({ value, label }))}
              invalid={!!err.groupSec}
            />
          </Field>
        </FormGrid>
      </div>
      <div>
        <Button type="submit" pending={pending}>
          {pending ? "Saving…" : channel ? "Save changes" : "Add destination"}
        </Button>
      </div>
    </form>
  );
}

export function ChannelActions({ channel }: { channel: ChannelView }) {
  const [pending, start] = useTransition();
  const [testing, startTest] = useTransition();
  const [editing, setEditing] = useState(false);
  const [confirm, dialog] = useConfirm();
  const toast = useToast();
  return (
    <div style={{ ...s.row(space.sm), justifyContent: "flex-end" }}>
      <Button
        variant="secondary"
        style={small}
        pending={testing}
        aria-label={`Send a test to ${channel.name}`}
        onClick={() =>
          startTest(async () => {
            const r = await testNotificationChannel(channel.id);
            toast(r?.ok ? { tone: "ok", message: r.ok } : { tone: "bad", message: r?.error ?? "The test failed.", duration: 0 });
          })
        }
      >
        {testing ? "Sending…" : "Send test"}
      </Button>
      <Button variant="secondary" style={small} aria-label={`Edit ${channel.name}`} onClick={() => setEditing(true)}>
        Edit
      </Button>
      <Button variant="secondary" style={small} pending={pending} aria-label={`${channel.enabled ? "Pause" : "Resume"} ${channel.name}`} onClick={() => start(() => setNotificationChannelEnabled(channel.id, !channel.enabled))}>
        {channel.enabled ? "Pause" : "Resume"}
      </Button>
      <Button
        variant="ghost"
        style={small}
        pending={pending}
        aria-label={`Remove ${channel.name}`}
        onClick={async () => {
          const ok = await confirm({ title: `Remove ${channel.name}?`, detail: "Nothing more is sent there. The event log isn't affected.", confirmLabel: "Remove", danger: true });
          if (ok) start(() => deleteNotificationChannel(channel.id));
        }}
      >
        Remove
      </Button>
      {editing ? (
        <Modal title={`Edit ${channel.name}`} onClose={() => setEditing(false)} width={680}>
          <ChannelForm channel={channel} onDone={() => setEditing(false)} />
        </Modal>
      ) : null}
      {dialog}
    </div>
  );
}
