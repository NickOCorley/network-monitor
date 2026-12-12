"use client";

/** Buttons that change whether a device is monitored: hide by MAC, unhide, and per-device overrides. */
import { useTransition, type CSSProperties } from "react";
import { hideDevice, setMonitorOverride, unhideMac, type FormState } from "@/app/(app)/actions";
import { Button } from "@/components/interactive";
import { useConfirm } from "@/ui/dialog";
import { useToast } from "@/ui/toast";

const small: CSSProperties = { minHeight: 30, padding: "2px 10px", fontSize: "0.82rem" };

function useRun() {
  const [pending, start] = useTransition();
  const toast = useToast();
  const run = (fn: () => Promise<FormState>) =>
    start(async () => {
      const r = await fn();
      if (r?.error) toast({ tone: "bad", message: r.error });
      else if (r?.ok) toast({ tone: "ok", message: r.ok });
    });
  return [pending, run] as const;
}

export function HideDevice({ id, name, mac, compact }: { id: number; name: string; mac: string; compact?: boolean }) {
  const [confirm, dialog] = useConfirm();
  const [pending, run] = useRun();
  return (
    <>
      <Button
        variant="secondary"
        pending={pending}
        style={compact ? small : undefined}
        onClick={async () => {
          const ok = await confirm({
            title: `Hide ${name}?`,
            detail: `It stops being monitored and is left out of the device list, the map and the dashboard. Its MAC address (${mac}) is remembered, so it stays hidden if it turns up at another address. Its history is kept. Unhide it any time from Settings → Monitored devices.`,
            confirmLabel: "Hide device",
          });
          if (ok) run(() => hideDevice(id));
        }}
      >
        {pending ? "Hiding…" : "Hide"}
      </Button>
      {dialog}
    </>
  );
}

export function UnhideMac({ mac, compact, label = "Unhide" }: { mac: string; compact?: boolean; label?: string }) {
  const [pending, run] = useRun();
  return (
    <Button variant={compact ? "ghost" : "secondary"} pending={pending} style={compact ? small : undefined} onClick={() => run(() => unhideMac(mac))}>
      {pending ? "Unhiding…" : label}
    </Button>
  );
}

/** Sets the device's own monitoring choice: true = always, false = never, null = follow the type rule. */
export function MonitorOverride({ id, value, label, compact, variant = "secondary" }: { id: number; value: boolean | null; label: string; compact?: boolean; variant?: "primary" | "secondary" | "ghost" }) {
  const [pending, run] = useRun();
  return (
    <Button variant={variant} pending={pending} style={compact ? small : undefined} onClick={() => run(() => setMonitorOverride(id, value))}>
      {label}
    </Button>
  );
}
