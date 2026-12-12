"use client";

import { useActionState, useEffect, useState } from "react";
import { saveMonitoredKinds, type FormState } from "@/app/(app)/actions";
import { Button } from "@/components/interactive";
import { kindLabels } from "@/lib/format";
import { DEVICE_KINDS, type DeviceKind } from "@/lib/kinds";
import { Checkbox } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { color, s, space } from "@/ui/theme";
import { useToast } from "@/ui/toast";

/** Network gear and servers: what most people mean by "only monitor the important things". */
const INFRASTRUCTURE: DeviceKind[] = ["server", "vm", "hypervisor", "firewall", "router", "switch", "ap", "storage", "ups"];

const HINTS: Partial<Record<DeviceKind, string>> = {
  server: "Windows and Linux servers",
  unknown: "Not identified yet. Discovery keeps trying; once one is identified, its type decides.",
  iot: "Cameras, sensors, smart plugs and the like",
};

export function DeviceTypeForm({ monitored, counts }: { monitored: DeviceKind[]; counts: Partial<Record<DeviceKind, number>> }) {
  const [state, action, pending] = useActionState<FormState, FormData>(saveMonitoredKinds, null);
  const toast = useToast();
  // The checkboxes are uncontrolled; the shortcuts set them by remounting with new defaults.
  const [ticked, setTicked] = useState(() => new Set(monitored));
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (state?.ok) toast({ tone: "ok", message: state.ok });
  }, [state, toast]);

  const preset = (kinds: readonly DeviceKind[]) => {
    setTicked(new Set(kinds));
    setVersion((v) => v + 1);
  };

  return (
    <form action={action} noValidate style={s.stack(space.md)}>
      {state?.error ? <Notice tone="bad">{state.error}</Notice> : null}
      <div style={s.row(space.sm)}>
        <span style={{ ...s.small, fontSize: "0.85rem" }}>Shortcuts:</span>
        <Button type="button" variant="ghost" style={{ minHeight: 30, padding: "2px 10px", fontSize: "0.82rem" }} onClick={() => preset(DEVICE_KINDS)}>
          Every type
        </Button>
        <Button type="button" variant="ghost" style={{ minHeight: 30, padding: "2px 10px", fontSize: "0.82rem" }} onClick={() => preset(INFRASTRUCTURE)}>
          Network gear and servers
        </Button>
      </div>
      <div style={{ ...s.grid(240, space.lg), rowGap: 0 }}>
        {DEVICE_KINDS.map((k) => (
          <Checkbox
            key={`${k}-${version}`}
            name="kinds"
            value={k}
            defaultChecked={ticked.has(k)}
            label={
              <span style={s.stack(0)}>
                <span>
                  {kindLabels[k] ?? k}{" "}
                  <span style={{ color: color.muted, fontSize: "0.82rem" }}>
                    ({counts[k] ?? 0} device{counts[k] === 1 ? "" : "s"})
                  </span>
                </span>
                {HINTS[k] ? <span style={{ ...s.small, fontSize: "0.8rem" }}>{HINTS[k]}</span> : null}
              </span>
            }
          />
        ))}
      </div>
      <div style={{ ...s.row(space.sm), paddingTop: space.md, borderTop: `1px solid ${color.border}` }}>
        <Button type="submit" pending={pending}>
          {pending ? "Saving…" : "Save"}
        </Button>
        <span style={{ ...s.small, fontSize: "0.85rem" }}>Applies straight away. Devices set to Always monitor or Never monitor keep their own setting.</span>
      </div>
    </form>
  );
}
