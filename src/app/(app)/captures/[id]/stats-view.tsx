"use client";

import { useState, type CSSProperties, type ReactNode } from "react";
import { TableWrap, td, th } from "@/components/bits";
import type { Conversation, Endpoint, ProtocolRow, WindowStats } from "@/lib/capture/parse";
import { addressFilter, pairFilter } from "@/lib/capture/view";
import { bytes as fmtBytes, duration } from "@/lib/format";
import { color, font, mix, radius, s, space } from "@/ui/theme";
import { chip } from "./packet-view";

const TOP = 100;
const num = (n: number) => n.toLocaleString("en-US");
const PROTO_NAMES: Record<string, string> = { "_ws.short": "cut short (packet size limit)", "_ws.malformed": "malformed", "_ws.unreassembled": "not reassembled", data: "data (not decoded)" };

/** The hierarchy without a protocol nested in itself (pgsql in pgsql: several messages in one packet), which Wireshark lists level by level. */
function folded(rows: ProtocolRow[]): ProtocolRow[] {
  const out: ProtocolRow[] = [];
  const stack: { depth: number; name: string; shown: number }[] = [];
  for (const r of rows) {
    while (stack.length && stack[stack.length - 1]!.depth >= r.depth) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent && parent.name === r.name) {
      stack.push({ depth: r.depth, name: r.name, shown: parent.shown });
      continue;
    }
    const shown = parent ? parent.shown + 1 : 0;
    stack.push({ depth: r.depth, name: r.name, shown });
    const same = out.find((o, i) => o.depth === shown && o.name === r.name && out.slice(i + 1).every((x) => x.depth > shown));
    if (same) {
      same.frames += r.frames;
      same.bytes += r.bytes;
    } else out.push({ ...r, depth: shown });
  }
  return out;
}

/** Wireshark's Statistics menu, for the window: protocol hierarchy, conversations and endpoints. */
export function StatsView({ stats, onFilter }: { stats: WindowStats; onFilter: (filter: string) => void }) {
  const [kind, setKind] = useState<"ip" | "tcp" | "udp">("ip");
  const total = stats.protocols[0]?.frames ?? 0;
  const protocols = folded(stats.protocols);
  const conv = [...stats[kind]].sort((a, b) => b.bytes - a.bytes).slice(0, TOP);
  const ends = [...stats.endpoints].sort((a, b) => b.bytes - a.bytes).slice(0, TOP);
  const cell = { ...td, fontFamily: font.mono, fontSize: "0.82rem", whiteSpace: "nowrap" } as const;
  const right = { ...cell, textAlign: "right" } as const;
  const filterBtn = (f: string | null) =>
    f ? (
      <button type="button" style={chip} onClick={() => onFilter(f)} title={f}>
        Filter
      </button>
    ) : null;

  if (!total) return <p style={{ margin: 0, color: color.muted }}>No packets in this window match.</p>;

  return (
    <div style={s.stack(space.lg)}>
      <section style={s.stack(space.sm)}>
        <h3 style={h3}>Protocols</h3>
        <TableWrap>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 560 }}>
            <thead>
              <tr>
                <th style={th}>Protocol</th>
                <th style={{ ...th, width: "36%" }}>Share of packets</th>
                <th style={{ ...th, textAlign: "right" }}>Packets</th>
                <th style={{ ...th, textAlign: "right" }}>Bytes</th>
              </tr>
            </thead>
            <tbody>
              {protocols.map((p, i) => {
                const pct = (p.frames / total) * 100;
                return (
                  <tr key={i}>
                    <td style={{ ...cell, paddingLeft: 12 + p.depth * 16 }}>{PROTO_NAMES[p.name] ?? p.name}</td>
                    <td style={td}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <div style={{ flex: 1, height: 8, borderRadius: radius.sm, background: color.sunken, overflow: "hidden" }}>
                          <div style={{ width: `${pct}%`, height: "100%", background: mix(color.accent, 70) }} />
                        </div>
                        <span style={{ width: 52, textAlign: "right", fontSize: "0.82rem", color: color.muted }}>{pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%</span>
                      </div>
                    </td>
                    <td style={right}>{num(p.frames)}</td>
                    <td style={right}>{fmtBytes(p.bytes)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      </section>

      <section style={s.stack(space.sm)}>
        <div style={s.between(space.sm)}>
          <h3 style={h3}>Conversations</h3>
          <div style={s.row(6)}>
            {(["ip", "tcp", "udp"] as const).map((k) => (
              <button key={k} type="button" onClick={() => setKind(k)} style={{ ...chip, ...(kind === k ? { background: color.accentSoft, borderColor: color.accent, color: color.accentStrong } : null) }}>
                {k === "ip" ? "IPv4" : k.toUpperCase()} · {stats[k].length}
              </button>
            ))}
          </div>
        </div>
        <ConvTable rows={conv} total={stats[kind].length} kind={kind} cell={cell} right={right} filterBtn={filterBtn} />
      </section>

      <section style={s.stack(space.sm)}>
        <h3 style={h3}>Endpoints (IPv4)</h3>
        <EndpointTable rows={ends} total={stats.endpoints.length} cell={cell} right={right} filterBtn={filterBtn} />
      </section>
    </div>
  );
}

type Cells = { cell: CSSProperties; right: CSSProperties; filterBtn: (f: string | null) => ReactNode };

function ConvTable({ rows, total, kind, cell, right, filterBtn }: { rows: Conversation[]; total: number; kind: "ip" | "tcp" | "udp" } & Cells) {
  if (!rows.length) return <p style={{ margin: 0, color: color.muted }}>None in this window.</p>;
  return (
    <>
      <TableWrap>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 820 }}>
          <thead>
            <tr>
              <th style={th}>Address A</th>
              <th style={th}>Address B</th>
              <th style={{ ...th, textAlign: "right" }}>Packets</th>
              <th style={{ ...th, textAlign: "right" }}>Bytes</th>
              <th style={{ ...th, textAlign: "right" }}>A → B</th>
              <th style={{ ...th, textAlign: "right" }}>B → A</th>
              <th style={{ ...th, textAlign: "right" }}>Lasted</th>
              <th style={th}>
                <span style={s.srOnly}>Filter</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c, i) => (
              <tr key={i}>
                <td style={cell}>{c.a}</td>
                <td style={cell}>{c.b}</td>
                <td style={right}>{num(c.frames)}</td>
                <td style={right}>{fmtBytes(c.bytes)}</td>
                <td style={right}>{fmtBytes(c.bytesAtoB)}</td>
                <td style={right}>{fmtBytes(c.bytesBtoA)}</td>
                <td style={right}>{c.duration < 1 ? `${Math.round(c.duration * 1000)} ms` : c.duration < 60 ? `${c.duration.toFixed(1)} s` : duration(Math.round(c.duration))}</td>
                <td style={{ ...td, textAlign: "right" }}>{filterBtn(pairFilter(kind, c.a, c.b))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {total > rows.length ? <p style={note}>The {rows.length} biggest of {num(total)}.</p> : null}
    </>
  );
}

function EndpointTable({ rows, total, cell, right, filterBtn }: { rows: Endpoint[]; total: number } & Cells) {
  if (!rows.length) return <p style={{ margin: 0, color: color.muted }}>None in this window.</p>;
  return (
    <>
      <TableWrap>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 680 }}>
          <thead>
            <tr>
              <th style={th}>Address</th>
              <th style={{ ...th, textAlign: "right" }}>Packets</th>
              <th style={{ ...th, textAlign: "right" }}>Bytes</th>
              <th style={{ ...th, textAlign: "right" }}>Sent</th>
              <th style={{ ...th, textAlign: "right" }}>Received</th>
              <th style={th}>
                <span style={s.srOnly}>Filter</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.address}>
                <td style={cell}>{e.address}</td>
                <td style={right}>{num(e.frames)}</td>
                <td style={right}>{fmtBytes(e.bytes)}</td>
                <td style={right}>{fmtBytes(e.txBytes)}</td>
                <td style={right}>{fmtBytes(e.rxBytes)}</td>
                <td style={{ ...td, textAlign: "right" }}>{filterBtn(addressFilter(e.address))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      {total > rows.length ? <p style={note}>The {rows.length} busiest of {num(total)}.</p> : null}
    </>
  );
}

const h3 = { margin: 0, fontSize: "0.95rem", color: color.ink } as const;
const note = { margin: 0, color: color.muted, fontSize: "0.82rem" } as const;
