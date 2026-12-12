"use client";

/**
 * Switch faceplate: every Ethernet port as a jack, laid out like the hardware (odd ports on top,
 * even below, in blocks of 12). Green = link up, amber = up below 1 Gb/s, empty = down, hatched =
 * turned off. Selecting a port lists the devices and MAC addresses the switch has seen on it; "All
 * ports" lists everything connected to the switch, each device once, on its own port.
 */
import Link from "next/link";
import { useState, type CSSProperties } from "react";
import { Panel } from "@/components/bits";
import { KindIcon } from "@/components/device-icon";
import { bps, speed } from "@/lib/format";
import { color, font, mix, radius, s, space } from "@/ui/theme";
import { scrollArea } from "./scroll";

export type PortInfo = {
  ifIndex: number;
  name: string;
  /** Number printed on the faceplate. */
  label: string;
  alias: string;
  up: boolean;
  adminUp: boolean;
  speedMbps: number | null;
  inBps: number | null;
  outBps: number | null;
  lag: boolean;
};

export type PortDevice = { id: number; name: string; ip: string; kind: string; mac: string | null; vendor: string | null };
export type PortMac = { mac: string; vendor: string | null; vlan: number | null };
export type PortAttachments = { devices: PortDevice[]; macs: PortMac[]; vlans: number[] };

type State = "up" | "slow" | "down" | "off";

const stateOf = (p: PortInfo): State => (!p.adminUp ? "off" : !p.up ? "down" : p.speedMbps !== null && p.speedMbps > 0 && p.speedMbps < 1000 ? "slow" : "up");

const STATE_LABEL: Record<State, string> = { up: "Up", slow: "Up below 1 Gb/s", down: "Down", off: "Turned off" };

function jackStyle(st: State, selected: boolean): CSSProperties {
  const fill =
    st === "up"
      ? color.ok
      : st === "slow"
        ? color.warn
        : st === "off"
          ? `repeating-linear-gradient(135deg, ${color.sunken} 0 3px, ${color.borderStrong} 3px 5px)`
          : color.subtle;
  return {
    position: "relative",
    display: "block",
    width: "100%",
    aspectRatio: "1 / 0.82",
    padding: 0,
    border: `1.5px solid ${st === "up" || st === "slow" ? "transparent" : color.borderStrong}`,
    borderRadius: 4,
    background: fill,
    boxShadow: selected
      ? `0 0 0 2px ${color.surface}, 0 0 0 4px ${color.accent}`
      : st === "up" || st === "slow"
        ? `0 0 10px ${mix(st === "up" ? color.ok : color.warn, 45)}, inset 0 -3px 0 rgba(0, 0, 0, 0.18)`
        : "inset 0 2px 3px rgba(0, 0, 0, 0.12)",
    cursor: "pointer",
    transition: "box-shadow 150ms ease, transform 150ms ease",
  };
}

/** Splits ports into faceplate blocks: 12 per block, trailing uplink ports (≤ 4) in their own. */
function blocks<T>(ports: T[]): T[][] {
  if (ports.length <= 12) return [ports];
  const rest = ports.length % 12;
  const main = rest > 0 && rest <= 4 ? ports.slice(0, ports.length - rest) : ports;
  const out: T[][] = [];
  for (let i = 0; i < main.length; i += 12) out.push(main.slice(i, i + 12));
  if (main !== ports) out.push(ports.slice(main.length));
  return out;
}

export type PortUnit = { name: string; groups: PortInfo[][] };

/** Selected: one port's ifIndex, or every port. */
type Selection = number | "all" | null;

/** The switch's "Ports" panel: the faceplate, with "All ports" at the top right. */
export function SwitchPorts({ units, hiddenUnits, lags, attachments }: { units: PortUnit[]; hiddenUnits: string[]; lags: PortInfo[]; attachments: Record<number, PortAttachments> }) {
  const ports = units.flatMap((u) => u.groups.flat());
  // Big switches get smaller jacks so 48 ports fit a normal screen.
  const big = Math.max(...units.map((u) => u.groups.flat().length)) > 30;
  const jackW = big ? 22 : 30;
  const gap = big ? 5 : 6;
  const [selected, setSelected] = useState<Selection>(null);
  const [hover, setHover] = useState<number | null>(null);
  const all = [...ports, ...lags];
  const sel = all.find((p) => p.ifIndex === selected) ?? null;
  const showAll = selected === "all";
  const connected = (p: PortInfo) => (attachments[p.ifIndex]?.devices.length ?? 0) + (attachments[p.ifIndex]?.macs.length ?? 0) > 0;
  const up = ports.filter((p) => p.up).length;

  const describe = (p: PortInfo) => {
    const a = attachments[p.ifIndex];
    const n = (a?.devices.length ?? 0) + (a?.macs.length ?? 0);
    return `Port ${p.label} (${p.name})${p.alias ? `, ${p.alias}` : ""}: ${STATE_LABEL[stateOf(p)].toLowerCase()}${p.up && p.speedMbps ? ` at ${speed(p.speedMbps)}` : ""}${n ? `, ${n} connected` : ""}`;
  };

  const jack = (p: PortInfo, row: "top" | "bottom") => {
    const st = stateOf(p);
    const isSel = selected === p.ifIndex || (showAll && connected(p));
    const count = (attachments[p.ifIndex]?.devices.length ?? 0) + (attachments[p.ifIndex]?.macs.length ?? 0);
    const num = <span style={{ fontFamily: font.mono, fontSize: "0.66rem", lineHeight: 1, color: isSel ? color.accentStrong : color.muted, fontWeight: isSel ? 700 : 500, textAlign: "center" }}>{p.label}</span>;
    return (
      <div key={p.ifIndex} style={{ display: "flex", flexDirection: "column", gap: 4, minWidth: 0 }}>
        {row === "top" ? num : null}
        <button
          type="button"
          aria-pressed={isSel}
          aria-label={describe(p)}
          title={describe(p)}
          onClick={() => setSelected(selected === p.ifIndex ? null : p.ifIndex)}
          onPointerEnter={() => setHover(p.ifIndex)}
          onPointerLeave={() => setHover(null)}
          style={{ ...jackStyle(st, isSel), transform: hover === p.ifIndex && !isSel ? "translateY(-1px)" : "none" }}
        >
          {/* The RJ45 latch notch, facing the edge of the block like on real switches. */}
          <span aria-hidden="true" style={{ position: "absolute", left: "32%", right: "32%", height: "22%", [row === "top" ? "bottom" : "top"]: -1.5, background: color.sunken, borderRadius: row === "top" ? "3px 3px 0 0" : "0 0 3px 3px" }} />
          {count ? <span aria-hidden="true" style={{ position: "absolute", right: 2, [row === "top" ? "top" : "bottom"]: 2, width: 5, height: 5, borderRadius: "50%", background: st === "up" || st === "slow" ? "rgba(255,255,255,0.9)" : color.muted }} /> : null}
        </button>
        {row === "bottom" ? num : null}
      </div>
    );
  };

  const allButton = (
    <button
      type="button"
      aria-pressed={showAll}
      onClick={() => setSelected(showAll ? null : "all")}
      style={{
        ...s.row(6),
        padding: "6px 12px",
        borderRadius: radius.pill,
        border: `1px solid ${showAll ? color.accent : color.borderStrong}`,
        background: showAll ? color.accentSoft : "transparent",
        color: showAll ? color.accentStrong : color.ink,
        fontSize: "0.84rem",
        fontWeight: 650,
        cursor: "pointer",
      }}
    >
      <span aria-hidden="true" style={{ display: "grid", gridTemplateColumns: "repeat(3, 4px)", gap: 2 }}>
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} style={{ width: 4, height: 4, borderRadius: 1, background: "currentColor", opacity: showAll ? 1 : 0.7 }} />
        ))}
      </span>
      {showAll ? "Showing all ports" : "All ports"}
    </button>
  );

  return (
    <Panel title="Ports" actions={allButton}>
    <div style={s.stack(space.md)}>
      {units.map((unit) => (
      <div key={unit.name} style={{ overflowX: "auto", ...scrollArea, paddingBottom: 4 }}>
        {units.length > 1 ? <div style={{ ...s.small, fontWeight: 650, marginBottom: 6 }}>Unit {unit.name}</div> : null}
        <div
          role="group"
          aria-label={`${units.length > 1 ? `Unit ${unit.name} ports` : "Switch ports"}: ${unit.groups.flat().filter((p) => p.up).length} of ${unit.groups.flat().length} up`}
          style={{
            // "safe": when it overflows, keep port 1 reachable instead of clipping the left side.
            justifyContent: "safe center",
            display: "flex",
            gap: big ? 14 : 18,
            width: "max-content",
            minWidth: "100%",
            boxSizing: "border-box",
            padding: "14px 16px",
            borderRadius: radius.md,
            background: `linear-gradient(180deg, ${color.sunken}, ${mix(color.sunken, 70)})`,
            border: `1px solid ${color.border}`,
            boxShadow: "inset 0 1px 0 rgba(255, 255, 255, 0.04)",
          }}
        >
          {unit.groups.flatMap((g) => blocks(g)).map((b, i) => {
            const cols = Math.ceil(b.length / 2);
            return (
              <div key={i} style={{ display: "grid", gridTemplateColumns: `repeat(${cols}, ${jackW}px)`, gridTemplateRows: "auto auto", gap: `6px ${gap}px` }}>
                {Array.from({ length: cols }, (_, c) => b[c * 2]).map((p) => (p ? jack(p, "top") : null))}
                {Array.from({ length: cols }, (_, c) => b[c * 2 + 1]).map((p, c) => (p ? jack(p, "bottom") : <div key={`gap${c}`} />))}
              </div>
            );
          })}
        </div>
      </div>
      ))}
      {hiddenUnits.length ? (
        <p style={{ ...s.small, fontSize: "0.82rem", marginTop: -6 }}>
          Stack position{hiddenUnits.length === 1 ? "" : "s"} {hiddenUnits.join(", ")}: listed by the switch, but nothing is up there, so {hiddenUnits.length === 1 ? "it's" : "they're"} hidden.
        </p>
      ) : null}

      <div style={{ ...s.row(space.md), flexWrap: "wrap", ...s.small, fontSize: "0.82rem" }}>
        {(["up", "slow", "down", "off"] as State[]).map((st) => (
          <span key={st} style={{ ...s.row(6) }}>
            <span aria-hidden="true" style={{ ...jackStyle(st, false), width: 14, height: 11, aspectRatio: "auto", boxShadow: "none", cursor: "default" }} />
            {STATE_LABEL[st]}
          </span>
        ))}
        <span style={{ ...s.row(6) }}>
          <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: "50%", background: color.muted }} />
          Something connected
        </span>
        <span style={{ marginLeft: "auto" }}>
          {up} of {ports.length} ports up
        </span>
      </div>

      {lags.length ? (
        <div style={{ ...s.row(space.sm), flexWrap: "wrap" }}>
          <span style={{ ...s.small, fontWeight: 650 }}>Port channels</span>
          {lags.map((p) => {
            const isSel = selected === p.ifIndex;
            return (
              <button
                key={p.ifIndex}
                type="button"
                aria-pressed={isSel}
                onClick={() => setSelected(isSel ? null : p.ifIndex)}
                style={{
                  ...s.row(6),
                  padding: "4px 10px",
                  borderRadius: radius.pill,
                  border: `1px solid ${isSel ? color.accent : color.border}`,
                  background: isSel ? color.accentSoft : color.surface,
                  color: color.ink,
                  fontSize: "0.82rem",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: p.up ? color.ok : color.borderStrong }} />
                {p.name}
                {p.alias ? <span style={{ color: color.muted, fontWeight: 500 }}>{p.alias}</span> : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {showAll ? (
        <AllPorts ports={all} attachments={attachments} onPick={setSelected} />
      ) : sel ? (
        <PortDetail port={sel} att={attachments[sel.ifIndex]} />
      ) : (
        <p style={s.small}>Select a port to see what&apos;s connected to it, or All ports for everything on this switch.</p>
      )}
    </div>
    </Panel>
  );
}

/**
 * Everything connected to the switch, grouped by port. An uplink learns every MAC behind it, so each
 * device (and unknown MAC) is listed once, on the port with the fewest MACs: the port it's plugged into.
 */
function AllPorts({ ports, attachments, onPick }: { ports: PortInfo[]; attachments: Record<number, PortAttachments>; onPick: (ifIndex: number) => void }) {
  const size = (p: PortInfo) => (attachments[p.ifIndex]?.devices.length ?? 0) + (attachments[p.ifIndex]?.macs.length ?? 0);
  const order = new Map(ports.map((p, i) => [p.ifIndex, i]));
  const better = (a: PortInfo, b: PortInfo | undefined) => !b || size(a) < size(b) || (size(a) === size(b) && order.get(a.ifIndex)! < order.get(b.ifIndex)!);
  const devHome = new Map<number, PortInfo>();
  const macHome = new Map<string, PortInfo>();
  for (const p of ports) {
    const a = attachments[p.ifIndex];
    if (!a) continue;
    for (const d of a.devices) if (better(p, devHome.get(d.id))) devHome.set(d.id, p);
    for (const m of a.macs) if (better(p, macHome.get(m.mac))) macHome.set(m.mac, p);
  }
  const rows = ports
    .map((p) => {
      const a = attachments[p.ifIndex];
      const devices = (a?.devices ?? []).filter((d) => devHome.get(d.id) === p);
      const seen = new Set<string>();
      const macs = (a?.macs ?? []).filter((m) => macHome.get(m.mac) === p && !seen.has(m.mac) && seen.add(m.mac));
      // Devices it also sees that live on other ports: it's an uplink.
      const behind = size(p) - devices.length - macs.length;
      return { port: p, devices, macs, behind };
    })
    .filter((r) => r.devices.length || r.macs.length);
  const nDev = devHome.size;
  const nMac = macHome.size;

  const cell: CSSProperties = { padding: "8px 10px", borderTop: `1px solid ${color.border}`, fontSize: "0.88rem", verticalAlign: "top" };
  const mono: CSSProperties = { fontFamily: font.mono, fontSize: "0.82rem" };
  return (
    <section aria-label="Everything connected to this switch" style={{ border: `1px solid ${color.border}`, borderRadius: radius.md, overflow: "hidden" }}>
      <div style={{ ...s.between(space.sm), flexWrap: "wrap", padding: "12px 14px", background: color.subtle }}>
        <strong style={{ color: color.ink }}>All ports</strong>
        <span style={{ ...s.small, fontSize: "0.84rem" }}>
          {nDev} known device{nDev === 1 ? "" : "s"}
          {nMac ? `, ${nMac} other MAC${nMac === 1 ? "" : "s"}` : ""} on {rows.length} port{rows.length === 1 ? "" : "s"}
        </span>
      </div>
      {rows.length ? (
        <div style={{ overflowX: "auto", ...scrollArea }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ textAlign: "left" }}>
                {["Port", "", "Device", "Address", "MAC", "Vendor"].map((h, i) => (
                  <th key={i} scope="col" style={{ ...cell, borderTop: "none", ...s.small, fontSize: "0.74rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em" }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            {rows.map(({ port, devices, macs, behind }) => {
              const n = devices.length + macs.length;
              const portCell = (
                <th scope="rowgroup" rowSpan={n} style={{ ...cell, textAlign: "left", whiteSpace: "nowrap", background: mix(color.subtle, 50) }}>
                  <button type="button" onClick={() => onPick(port.ifIndex)} title={`Show only ${port.name}`} style={{ padding: 0, border: "none", background: "none", color: color.ink, font: "inherit", fontWeight: 700, cursor: "pointer", textAlign: "left" }}>
                    <span style={mono}>{port.name}</span>
                  </button>
                  {port.alias ? <div style={{ ...s.small, fontSize: "0.8rem", fontWeight: 500 }}>{port.alias}</div> : null}
                  {behind > 0 ? <div style={{ ...s.small, fontSize: "0.78rem", fontWeight: 500 }}>Uplink: also sees {behind} on other ports</div> : null}
                </th>
              );
              return (
                <tbody key={port.ifIndex}>
                  {devices.map((d, i) => (
                    <tr key={`d${d.id}`}>
                      {i === 0 ? portCell : null}
                      <td style={{ ...cell, width: 28, color: color.muted }}>
                        <KindIcon kind={d.kind} size={18} />
                      </td>
                      <td style={cell}>
                        <Link href={`/devices/${d.id}`} style={{ color: color.ink, fontWeight: 650, textDecoration: "none" }}>
                          {d.name}
                        </Link>
                      </td>
                      <td style={{ ...cell, ...mono }}>{d.ip}</td>
                      <td style={{ ...cell, ...mono, color: color.muted }}>{d.mac ?? ""}</td>
                      <td style={{ ...cell, color: color.muted }}>{d.vendor ?? ""}</td>
                    </tr>
                  ))}
                  {macs.map((m, i) => (
                    <tr key={`m${m.mac}`}>
                      {i === 0 && !devices.length ? portCell : null}
                      <td style={{ ...cell, width: 28, color: color.muted }}>
                        <KindIcon kind="unknown" size={18} />
                      </td>
                      <td style={{ ...cell, color: color.muted }}>Not in the device list</td>
                      <td style={{ ...cell, ...mono, color: color.muted }}>{m.vlan !== null ? `VLAN ${m.vlan}` : ""}</td>
                      <td style={{ ...cell, ...mono }}>{m.mac}</td>
                      <td style={{ ...cell, color: color.muted }}>{m.vendor ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              );
            })}
          </table>
        </div>
      ) : (
        <p style={{ ...s.small, padding: "12px 14px" }}>The switch hasn&apos;t reported any MAC addresses yet.</p>
      )}
    </section>
  );
}

function PortDetail({ port, att }: { port: PortInfo; att: PortAttachments | undefined }) {
  const st = stateOf(port);
  const tone = st === "up" ? color.ok : st === "slow" ? color.warn : color.muted;
  const devices = att?.devices ?? [];
  const macs = att?.macs ?? [];
  const cell: CSSProperties = { padding: "8px 10px", borderTop: `1px solid ${color.border}`, fontSize: "0.88rem", verticalAlign: "top" };
  const mono: CSSProperties = { fontFamily: font.mono, fontSize: "0.82rem" };
  return (
    <section aria-label={`Port ${port.name}`} style={{ border: `1px solid ${color.border}`, borderRadius: radius.md, overflow: "hidden" }}>
      <div style={{ ...s.between(space.sm), flexWrap: "wrap", padding: "12px 14px", background: color.subtle }}>
        <div style={s.stack(2)}>
          <strong style={{ color: color.ink }}>
            <span style={mono}>{port.name}</span>
            {port.alias ? ` · ${port.alias}` : ""}
          </strong>
          <span style={{ ...s.small, fontSize: "0.84rem" }}>
            <span style={{ color: tone, fontWeight: 650 }}>{STATE_LABEL[st]}</span>
            {port.up && port.speedMbps ? ` · ${speed(port.speedMbps)}` : ""}
            {port.up && (port.inBps !== null || port.outBps !== null) ? ` · in ${bps(port.inBps)}, out ${bps(port.outBps)}` : ""}
            {att?.vlans.length ? ` · VLAN${att.vlans.length > 1 ? "s" : ""} ${att.vlans.join(", ")}` : ""}
          </span>
        </div>
        <span style={{ ...s.small, fontSize: "0.84rem" }}>
          {devices.length} known device{devices.length === 1 ? "" : "s"}
          {macs.length ? `, ${macs.length} other MAC${macs.length === 1 ? "" : "s"}` : ""}
        </span>
      </div>
      {devices.length || macs.length ? (
        <div style={{ overflowX: "auto", ...scrollArea }}>
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <tbody>
              {devices.map((d) => (
                <tr key={`d${d.id}`}>
                  <td style={{ ...cell, width: 28, color: color.muted }}>
                    <KindIcon kind={d.kind} size={18} />
                  </td>
                  <td style={cell}>
                    <Link href={`/devices/${d.id}`} style={{ color: color.ink, fontWeight: 650, textDecoration: "none" }}>
                      {d.name}
                    </Link>
                  </td>
                  <td style={{ ...cell, ...mono }}>{d.ip}</td>
                  <td style={{ ...cell, ...mono, color: color.muted }}>{d.mac ?? ""}</td>
                  <td style={{ ...cell, color: color.muted }}>{d.vendor ?? ""}</td>
                </tr>
              ))}
              {macs.map((m) => (
                <tr key={`m${m.mac}${m.vlan}`}>
                  <td style={{ ...cell, width: 28, color: color.muted }}>
                    <KindIcon kind="unknown" size={18} />
                  </td>
                  <td style={{ ...cell, color: color.muted }}>Not in the device list</td>
                  <td style={{ ...cell, ...mono, color: color.muted }}>{m.vlan !== null ? `VLAN ${m.vlan}` : ""}</td>
                  <td style={{ ...cell, ...mono }}>{m.mac}</td>
                  <td style={{ ...cell, color: color.muted }}>{m.vendor ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p style={{ ...s.small, padding: "12px 14px" }}>{port.up ? "Link is up, but the switch hasn't reported any MAC addresses on this port yet." : "Nothing is plugged in (or the other end is off)."}</p>
      )}
    </section>
  );
}
