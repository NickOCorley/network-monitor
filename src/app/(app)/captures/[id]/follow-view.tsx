"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/interactive";
import { asciiOf, clock, conversationFilter, fromBase64, hex2 } from "@/lib/capture/view";
import { bytes as fmtBytes } from "@/lib/format";
import { Modal } from "@/ui/dialog";
import { Notice } from "@/ui/notice";
import { color, s, space } from "@/ui/theme";
import { chip, pane } from "./packet-view";

type Chunk = { from: 0 | 1; data: Uint8Array };
type Loaded = { nodes: [string, string]; chunks: Chunk[]; truncated: boolean; file: { start: string; end: string } } | { error: string };

/** Wireshark's Follow TCP/UDP Stream: both sides of a conversation, one color each. */
export function FollowView({ captureId, file, proto, stream, tz, onFilter, onClose }: { captureId: number; file: string; proto: "tcp" | "udp"; stream: number; tz: string; onFilter: (f: string) => void; onClose: () => void }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [mode, setMode] = useState<"ascii" | "hex">("ascii");
  const [side, setSide] = useState<"both" | 0 | 1>("both");

  useEffect(() => {
    const ac = new AbortController();
    fetch(`/api/captures/${captureId}?view=follow&file=${encodeURIComponent(file)}&proto=${proto}&stream=${stream}`, { signal: ac.signal })
      .then((r) => r.json())
      .then((j) => {
        if (j.error && !j.nodes?.[0]) return setData({ error: j.error });
        setData({ nodes: j.nodes, truncated: j.truncated, file: j.file, chunks: (j.chunks as { from: 0 | 1; data: string }[]).map((c) => ({ from: c.from, data: fromBase64(c.data) })) });
      })
      .catch((e) => {
        if (!ac.signal.aborted) setData({ error: String(e) });
      });
    return () => ac.abort();
  }, [captureId, file, proto, stream]);

  const sideColor = (from: 0 | 1) => (from === 0 ? { color: "#b8282f", background: "#fbeded" } : { color: "#1f3fae", background: "#ecf0fd" });
  const ok = data && !("error" in data) ? data : null;
  const totals = ok ? ([0, 1] as const).map((n) => ok.chunks.filter((c) => c.from === n).reduce((t, c) => t + c.data.length, 0)) : [0, 0];
  const shown = ok ? ok.chunks.filter((c) => side === "both" || c.from === side) : [];
  const convFilter = ok ? conversationFilter(proto, ok.nodes[0], ok.nodes[1]) : null;

  return (
    <Modal
      title={`Follow ${proto.toUpperCase()} stream`}
      description={ok ? `${ok.nodes[0]} ⇄ ${ok.nodes[1]}` : undefined}
      onClose={onClose}
      width={1000}
      footer={
        <>
          {convFilter ? (
            <Button
              variant="secondary"
              onClick={() => {
                onFilter(convFilter);
                onClose();
              }}
            >
              Show only these packets
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      {!data ? (
        <p style={{ color: color.muted, margin: 0 }}>Reading the conversation…</p>
      ) : "error" in data ? (
        <Notice tone="bad">{data.error}</Notice>
      ) : (
        <div style={s.stack(space.sm)}>
          <div style={{ ...s.between(space.sm), flexWrap: "wrap" }}>
            <div style={{ ...s.row(6), fontSize: "0.85rem" }}>
              <button type="button" style={{ ...chip, ...(side === "both" ? sel : null) }} onClick={() => setSide("both")}>
                Both directions
              </button>
              {([0, 1] as const).map((n) => (
                <button key={n} type="button" style={{ ...chip, ...(side === n ? sel : null) }} onClick={() => setSide(n)}>
                  <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: 2, marginRight: 6, background: sideColor(n).color }} />
                  {data.nodes[n]} → {data.nodes[n === 0 ? 1 : 0]} · {fmtBytes(totals[n]!)}
                </button>
              ))}
            </div>
            <div style={{ ...s.row(6), fontSize: "0.85rem" }}>
              <button type="button" style={{ ...chip, ...(mode === "ascii" ? sel : null) }} onClick={() => setMode("ascii")}>
                Text
              </button>
              <button type="button" style={{ ...chip, ...(mode === "hex" ? sel : null) }} onClick={() => setMode("hex")}>
                Hex dump
              </button>
            </div>
          </div>
          <div style={{ ...pane, maxHeight: "56vh", padding: "8px 10px" }}>
            {shown.length ? (
              shown.map((c, i) => (
                <div key={i} style={{ ...sideColor(c.from), whiteSpace: mode === "ascii" ? "pre-wrap" : "pre", wordBreak: "break-all", padding: "0 4px" }}>
                  {mode === "ascii" ? asciiOf(c.data) : hexLines(c.data)}
                </div>
              ))
            ) : (
              <span style={{ color: color.muted }}>No data was sent in this conversation (only handshakes and acknowledgements).</span>
            )}
          </div>
          <p style={{ margin: 0, color: color.muted, fontSize: "0.82rem" }}>
            From the capture file covering {clock(new Date(data.file.start).getTime(), tz, true)} to {clock(new Date(data.file.end).getTime(), tz)}: a conversation that went on longer is cut at the file&apos;s edges.
            {data.truncated ? " Only the first 512 KB is shown." : ""} Encrypted traffic (HTTPS, SSH) shows as unreadable bytes; with a short packet size, each packet&apos;s data is cut off too.
          </p>
        </div>
      )}
    </Modal>
  );
}

const sel = { background: color.accentSoft, borderColor: color.accent, color: color.accentStrong };

function hexLines(d: Uint8Array): string {
  const out: string[] = [];
  for (let i = 0; i < d.length; i += 16) {
    const row = Array.from(d.slice(i, i + 16));
    const hex = row.map(hex2).join(" ").padEnd(47, " ");
    out.push(`${i.toString(16).padStart(8, "0")}  ${hex}  ${row.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("")}`);
  }
  return out.join("\n");
}
