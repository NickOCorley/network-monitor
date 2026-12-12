"use client";

import { useMemo, useState } from "react";
import { scrollArea } from "@/components/scroll";
import type { DetailNode } from "@/lib/capture/parse";
import { fieldFilter, hex2 } from "@/lib/capture/view";
import { color, font, mix, radius, s, space } from "@/ui/theme";

type Path = string;
const pathOf = (p: number[]) => p.join(".");

/** The deepest node with bytes that covers offset, with the path to it. */
function nodeAt(tree: DetailNode[], offset: number): number[] | null {
  let best: { path: number[]; size: number } | null = null;
  const walk = (nodes: DetailNode[], path: number[]) =>
    nodes.forEach((n, i) => {
      const p = [...path, i];
      if (n.size > 0 && offset >= n.pos && offset < n.pos + n.size && (!best || n.size <= best.size)) best = { path: p, size: n.size };
      walk(n.children, p);
    });
  walk(tree, []);
  return (best as { path: number[] } | null)?.path ?? null;
}

function get(tree: DetailNode[], path: number[]): DetailNode | null {
  let list = tree;
  let node: DetailNode | null = null;
  for (const i of path) {
    node = list[i] ?? null;
    if (!node) return null;
    list = node.children;
  }
  return node;
}

/** Wireshark's details and bytes panes for one packet. */
export function PacketView({ tree, bytes, onFilter }: { tree: DetailNode[]; bytes: Uint8Array | null; onFilter: (filter: string) => void }) {
  const [open, setOpen] = useState<Set<Path>>(() => new Set());
  const [selected, setSelected] = useState<number[] | null>(null);
  const node = selected ? get(tree, selected) : null;
  const range = node && node.size > 0 ? [node.pos, node.pos + node.size] : null;
  const filter = node?.value !== undefined ? fieldFilter(node.name, node.value) : null;

  const toggle = (p: Path) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(p)) n.delete(p);
      else n.add(p);
      return n;
    });

  const select = (path: number[]) => {
    setSelected(path);
    // Open everything above it, as Wireshark does when you click a byte.
    setOpen((o) => {
      const n = new Set(o);
      for (let i = 1; i < path.length; i++) n.add(pathOf(path.slice(0, i)));
      return n;
    });
  };

  const rows: { node: DetailNode; path: number[]; depth: number }[] = [];
  const walk = (nodes: DetailNode[], path: number[], depth: number) =>
    nodes.forEach((n, i) => {
      const p = [...path, i];
      rows.push({ node: n, path: p, depth });
      if (n.children.length && open.has(pathOf(p))) walk(n.children, p, depth + 1);
    });
  walk(tree, [], 0);
  const sel = selected ? pathOf(selected) : null;

  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 420px), 1fr))", gap: space.md, minWidth: 0 }}>
      <div style={{ ...s.stack(6), minWidth: 0 }}>
        <div style={{ ...s.between(space.sm), minHeight: 30 }}>
          <strong style={{ color: color.ink, fontSize: "0.9rem" }}>Details</strong>
          <div style={s.row(6)}>
            {filter ? (
              <button type="button" onClick={() => onFilter(filter)} title={`Show only packets where ${filter}`} style={chip}>
                Filter on <code style={{ fontFamily: font.mono }}>{filter.length > 48 ? `${filter.slice(0, 46)}…` : filter}</code>
              </button>
            ) : null}
            <button type="button" style={chip} onClick={() => setOpen(new Set())}>
              Collapse all
            </button>
            <button
              type="button"
              style={chip}
              onClick={() => {
                const all = new Set<Path>();
                const w = (nodes: DetailNode[], path: number[]) =>
                  nodes.forEach((n, i) => {
                    if (!n.children.length) return;
                    all.add(pathOf([...path, i]));
                    w(n.children, [...path, i]);
                  });
                w(tree, []);
                setOpen(all);
              }}
            >
              Expand all
            </button>
          </div>
        </div>
        <div role="tree" aria-label="Packet details" style={{ ...pane, maxHeight: 420 }}>
          {rows.map(({ node: n, path, depth }) => {
            const key = pathOf(path);
            const isSel = key === sel;
            const kids = n.children.length > 0;
            return (
              <div
                key={key}
                role="treeitem"
                aria-expanded={kids ? open.has(key) : undefined}
                aria-selected={isSel}
                onClick={() => select(path)}
                onDoubleClick={() => kids && toggle(key)}
                style={{
                  display: "flex",
                  alignItems: "flex-start",
                  gap: 2,
                  padding: `1px 6px 1px ${6 + depth * 16}px`,
                  cursor: "default",
                  background: isSel ? color.accent : undefined,
                  color: isSel ? color.onAccent : depth === 0 ? color.ink : color.text,
                  fontWeight: depth === 0 ? 650 : 400,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                }}
              >
                <button
                  type="button"
                  aria-label={kids ? (open.has(key) ? "Collapse" : "Expand") : undefined}
                  tabIndex={-1}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (kids) toggle(key);
                    select(path);
                  }}
                  style={{ flex: "none", width: 16, border: 0, padding: 0, background: "none", color: "inherit", font: "inherit", cursor: kids ? "pointer" : "default", visibility: kids ? "visible" : "hidden" }}
                >
                  {open.has(key) ? "▾" : "▸"}
                </button>
                <span>{n.label}</span>
              </div>
            );
          })}
        </div>
      </div>
      <div style={{ ...s.stack(6), minWidth: 0 }}>
        <div style={{ ...s.between(space.sm), minHeight: 30 }}>
          <strong style={{ color: color.ink, fontSize: "0.9rem" }}>Bytes</strong>
          {bytes ? <span style={{ color: color.muted, fontSize: "0.82rem" }}>{bytes.length} bytes captured{range ? ` · ${range[1]! - range[0]!} selected` : ""}</span> : null}
        </div>
        {bytes ? (
          <HexDump
            bytes={bytes}
            range={range as [number, number] | null}
            onPick={(i) => {
              const p = nodeAt(tree, i);
              if (p) select(p);
            }}
          />
        ) : (
          <div style={{ ...pane, color: color.muted, padding: 12 }}>The bytes of this packet couldn&apos;t be read.</div>
        )}
      </div>
    </div>
  );
}

function HexDump({ bytes, range, onPick }: { bytes: Uint8Array; range: [number, number] | null; onPick: (offset: number) => void }) {
  const lines = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < bytes.length; i += 16) out.push(i);
    return out;
  }, [bytes]);
  const on = (i: number) => (range ? i >= range[0] && i < range[1] : false);
  const hi = { background: color.accent, color: color.onAccent, borderRadius: 2 };
  return (
    <div style={{ ...pane, maxHeight: 420, padding: "6px 10px" }}>
      {lines.map((start) => (
        <div key={start} style={{ display: "flex", gap: 14, whiteSpace: "pre" }}>
          <span style={{ color: color.muted }}>{start.toString(16).padStart(4, "0")}</span>
          <span>
            {Array.from({ length: 16 }, (_, k) => {
              const i = start + k;
              if (i >= bytes.length) return <span key={k}>{k === 8 ? "    " : "   "}</span>;
              return (
                <span key={k}>
                  {k === 8 ? " " : ""}
                  <span onClick={() => onPick(i)} style={{ cursor: "pointer", ...(on(i) ? hi : null) }}>
                    {hex2(bytes[i]!)}
                  </span>
                  {on(i) && on(i + 1) && k !== 15 ? <span style={hi}> </span> : " "}
                </span>
              );
            })}
          </span>
          <span>
            {Array.from({ length: Math.min(16, bytes.length - start) }, (_, k) => {
              const i = start + k;
              const b = bytes[i]!;
              return (
                <span key={k} onClick={() => onPick(i)} style={{ cursor: "pointer", ...(on(i) ? hi : null) }}>
                  {b >= 32 && b < 127 ? String.fromCharCode(b) : "."}
                </span>
              );
            })}
          </span>
        </div>
      ))}
    </div>
  );
}

export const pane = {
  fontFamily: font.mono,
  fontSize: "0.8rem",
  lineHeight: 1.55,
  border: `1px solid ${color.border}`,
  borderRadius: radius.sm,
  background: color.surface,
  overflow: "auto",
  ...scrollArea,
  padding: "4px 0",
  color: color.text,
} as const;

export const chip = {
  font: "inherit",
  fontSize: "0.8rem",
  padding: "3px 10px",
  borderRadius: 999,
  border: `1px solid ${color.border}`,
  background: color.surface,
  color: color.text,
  cursor: "pointer",
  whiteSpace: "nowrap",
  boxShadow: `0 1px 0 ${mix(color.ink, 4)}`,
} as const;
