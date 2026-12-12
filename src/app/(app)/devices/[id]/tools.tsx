"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/interactive";
import { Input } from "@/ui/form";
import { color, font, radius, s, space } from "@/ui/theme";
import { pingTool, portTool, traceTool, wakeTool, type ToolResult } from "./tools-actions";

const small = { minHeight: 38, padding: "6px 14px", fontSize: "0.88rem" };

/** Ping, trace route, port test and Wake-on-LAN against this device, with the output below. */
export function DeviceTools({ id, hasMac, suggestedPort }: { id: number; hasMac: boolean; suggestedPort: number }) {
  const [pending, start] = useTransition();
  const [running, setRunning] = useState<string | null>(null);
  const [result, setResult] = useState<ToolResult | null>(null);
  const [port, setPort] = useState(String(suggestedPort));

  const run = (name: string, fn: () => Promise<ToolResult>) =>
    start(async () => {
      setRunning(name);
      setResult(null);
      try {
        setResult(await fn());
      } catch (err) {
        setResult({ ok: false, title: name, lines: [(err as Error).message] });
      } finally {
        setRunning(null);
      }
    });

  return (
    <div style={s.stack(space.md)}>
      <div style={{ ...s.row(space.sm), alignItems: "center" }}>
        <Button variant="secondary" style={small} pending={running === "ping"} disabled={pending} onClick={() => run("ping", () => pingTool(id))}>
          Ping
        </Button>
        <Button variant="secondary" style={small} pending={running === "trace"} disabled={pending} onClick={() => run("trace", () => traceTool(id))}>
          {running === "trace" ? "Tracing (up to 45 s)…" : "Trace route"}
        </Button>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <label htmlFor={`port-${id}`} style={{ fontSize: "0.88rem", fontWeight: 650 }}>
            Port
          </label>
          <Input id={`port-${id}`} inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, "").slice(0, 5))} style={{ width: 90, minHeight: 38 }} />
          <Button variant="secondary" style={small} pending={running === "port"} disabled={pending} onClick={() => run("port", () => portTool(id, Number(port)))}>
            Test port
          </Button>
        </span>
        <Button variant="secondary" style={small} pending={running === "wake"} disabled={pending || !hasMac} aria-describedby={hasMac ? undefined : `wol-${id}`} onClick={() => run("wake", () => wakeTool(id))}>
          Wake-on-LAN
        </Button>
        {!hasMac ? (
          <span id={`wol-${id}`} style={{ ...s.small, fontSize: "0.8rem" }}>
            Wake-on-LAN needs the MAC address.
          </span>
        ) : null}
      </div>
      {result ? (
        <div role="status" aria-live="polite" style={{ border: `1px solid ${result.ok ? color.border : color.bad}`, borderRadius: radius.md, overflow: "hidden" }}>
          <div style={{ padding: "8px 12px", fontWeight: 650, fontSize: "0.88rem", background: result.ok ? color.sunken : color.badBg, color: result.ok ? color.ink : color.bad }}>{result.title}</div>
          <pre style={{ margin: 0, padding: "10px 12px", fontFamily: font.mono, fontSize: "0.82rem", lineHeight: 1.55, whiteSpace: "pre-wrap", color: color.text }}>{result.lines.join("\n")}</pre>
        </div>
      ) : null}
    </div>
  );
}
