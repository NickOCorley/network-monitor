"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/components/interactive";
import { CAPTURE_FILTER_EXAMPLES, SNAPLEN_OPTIONS } from "@/lib/capture-options";
import { Modal, useConfirm } from "@/ui/dialog";
import { Field, FormGrid, Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { Select } from "@/ui/select";
import { color, font, s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";
import type { FormState } from "../actions";
import { deleteCapture, saveCapture, setCaptureEnabled } from "./actions";

const small = { minHeight: 36, padding: "4px 12px", fontSize: "0.86rem" };

export type CaptureView = { id: number; name: string; iface: string; filter: string; snaplen: number; enabled: boolean };
export type InterfaceOption = { value: string; label: string };

/** Adds a capture, or edits one (in a dialog). */
export function CaptureForm({ capture, interfaces, onDone }: { capture?: CaptureView; interfaces: InterfaceOption[]; onDone?: () => void }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveCapture, null);
  const formRef = useRef<HTMLFormElement>(null);
  const v = state?.values ?? {};
  const [filter, setFilter] = useState(v.filter ?? capture?.filter ?? "");
  const toast = useToast();
  const router = useRouter();
  const snapHint = (val: string) => SNAPLEN_OPTIONS.find((o) => o.value === val)?.hint;
  const [snap, setSnap] = useState(v.snaplen ?? String(capture?.snaplen ?? 512));

  useEffect(() => {
    if (!state?.ok) return;
    toast({ tone: state.error ? "warn" : "ok", message: state.error ? `${state.ok} It isn't recording: ${state.error}` : state.ok, duration: state.error ? 10000 : 5000 });
    if (!state.error) {
      if (!capture) {
        formRef.current?.reset();
        setFilter("");
      }
      onDone?.();
    }
    router.refresh();
  }, [state, toast, onDone, capture, router]);

  const e = state?.fieldErrors ?? {};
  // A saved interface the server no longer has still shows (and can be kept).
  const ifaceOptions = capture && !interfaces.some((i) => i.value === capture.iface) ? [{ value: capture.iface, label: `${capture.iface} (not found now)` }, ...interfaces] : interfaces;
  return (
    <form ref={formRef} action={action} noValidate style={s.stack(space.md)}>
      {capture ? <input type="hidden" name="id" value={capture.id} /> : null}
      {state?.error && !state.ok ? <Notice tone="bad">{state.error}</Notice> : null}
      {state?.ok && state.error ? <Notice tone="bad" title="Saved, but it isn't recording">{state.error}</Notice> : null}
      <FormGrid min={240}>
        <Field label="Name" htmlFor="cap-name" error={e.name}>
          <Input id="cap-name" name="name" defaultValue={v.name ?? capture?.name ?? ""} placeholder="Firewall uplink" maxLength={60} invalid={Boolean(e.name)} autoComplete="off" />
        </Field>
        <Field label="Interface" htmlFor="cap-iface" error={e.iface} hint="On the server. It sees the server's own traffic, plus whatever a switch mirrors to it.">
          {ifaceOptions.length ? (
            <Select id="cap-iface" name="iface" label="Interface" options={ifaceOptions} defaultValue={v.iface ?? capture?.iface ?? ifaceOptions[0]?.value} invalid={Boolean(e.iface)} />
          ) : (
            <Input id="cap-iface" name="iface" defaultValue={v.iface ?? capture?.iface ?? "eth0"} placeholder="eth0" invalid={Boolean(e.iface)} />
          )}
        </Field>
      </FormGrid>
      <Field label="Keep of each packet" htmlFor="cap-snap" error={e.snaplen} hint={snapHint(snap)}>
        <Select id="cap-snap" name="snaplen" label="Keep of each packet" options={SNAPLEN_OPTIONS} value={snap} onChange={setSnap} />
      </Field>
      <Field label="Capture filter" htmlFor="cap-filter" optional error={e.filter} hint="tcpdump syntax: only matching packets are recorded. Empty records everything.">
        <div style={s.stack(space.xs)}>
          <Input id="cap-filter" name="filter" value={filter} onChange={(ev) => setFilter(ev.target.value)} placeholder="not port 22" maxLength={500} spellCheck={false} autoComplete="off" style={{ fontFamily: font.mono }} invalid={Boolean(e.filter)} />
          <div style={{ ...s.row(6), fontSize: "0.82rem" }}>
            {CAPTURE_FILTER_EXAMPLES.filter((x) => x.filter).map((x) => (
              <button
                key={x.filter}
                type="button"
                title={x.label}
                onClick={() => setFilter(x.filter)}
                style={{ font: "inherit", fontFamily: font.mono, padding: "2px 8px", borderRadius: 999, border: `1px solid ${color.border}`, background: color.surface, color: color.text, cursor: "pointer" }}
              >
                {x.filter}
              </button>
            ))}
          </div>
        </div>
      </Field>
      <div style={s.row(space.sm)}>
        <Button type="submit" pending={pending}>
          {pending ? (capture ? "Saving…" : "Starting…") : capture ? "Save" : "Start capture"}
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

/** Start/stop, edit and delete, for a row of the captures table or the explorer's header. */
export function CaptureActions({ capture, interfaces, compact = true }: { capture: CaptureView; interfaces: InterfaceOption[]; compact?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [confirm, dialog] = useConfirm();
  const [pending, start] = useTransition();
  const toast = useToast();
  const router = useRouter();
  const style = compact ? small : undefined;
  return (
    <div style={{ ...s.row(space.xs), flexWrap: "nowrap", justifyContent: "flex-end" }}>
      <Button
        variant="secondary"
        style={style}
        pending={pending}
        onClick={() =>
          start(async () => {
            const r = await setCaptureEnabled(capture.id, !capture.enabled);
            toast({ tone: r.ok ? "ok" : "warn", message: r.ok ? `${capture.name}: ${r.message}` : `${capture.name} isn't recording: ${r.message}`, duration: r.ok ? 4000 : 10000 });
            router.refresh();
          })
        }
      >
        {capture.enabled ? "Stop" : "Start"}
      </Button>
      <Button variant="ghost" style={style} onClick={() => setEditing(true)}>
        Edit
      </Button>
      <Button
        variant="ghost"
        style={{ ...style, color: color.bad }}
        onClick={async () => {
          const ok = await confirm({
            title: `Delete "${capture.name}"?`,
            detail: "It stops recording, and everything it recorded is deleted from the server. Download what you need first. This can't be undone.",
            confirmLabel: "Delete capture and files",
            danger: true,
          });
          if (!ok) return;
          start(async () => {
            await deleteCapture(capture.id);
            toast({ tone: "ok", message: `"${capture.name}" deleted` });
            router.push("/captures");
            router.refresh();
          });
        }}
      >
        Delete
      </Button>
      {editing ? (
        <Modal title={`Edit ${capture.name}`} description="Changing the interface, filter or packet size starts a new file; what's recorded so far is kept." onClose={() => setEditing(false)} width={640}>
          <CaptureForm capture={capture} interfaces={interfaces} onDone={() => setEditing(false)} />
        </Modal>
      ) : null}
      {dialog}
    </div>
  );
}
