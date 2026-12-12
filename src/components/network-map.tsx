"use client";

/**
 * Network map: a top-down tree of nodes (HTML cards, so text, links and focus behave normally)
 * over an SVG layer of orthogonal connector lines. Leaf devices stack in a column under their parent
 * so a switch with 40 devices stays readable. Drag to pan, Ctrl/⌘ + scroll (or the buttons) to zoom,
 * search to highlight. "Show as list" renders the same tree as nested lists.
 */
import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { kindLabels } from "@/lib/format";
import type { MapNode, MapStatus } from "@/lib/topology";
import { Input } from "@/ui/form";
import { KindIcon } from "./device-icon";
import { color, mix, radius, s, shadow, space } from "@/ui/theme";

const NODE_W = 212;
const NODE_H = 58;
const LEAF_H = 46;
const LEAF_GAP = 8;
const H_GAP = 28;
const V_GAP = 50;
const INDENT = 20;
const ROOT_GAP = 64;
const PAD = 24;

const STATUS: Record<MapStatus, { label: string; fg: string }> = {
  up: { label: "Up", fg: color.ok },
  down: { label: "Down", fg: color.bad },
  unknown: { label: "Not checked", fg: color.faint },
  paused: { label: "Not monitored", fg: color.muted },
};

function Dot({ status }: { status: MapStatus }) {
  const c = STATUS[status].fg;
  return <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: "50%", flex: "none", boxSizing: "border-box", background: status === "unknown" || status === "paused" ? "transparent" : c, border: `2px solid ${c}` }} />;
}

/** A small accent tag beside a name ("Gateway"). */
function Badge({ children }: { children: ReactNode }) {
  return (
    <span style={{ flex: "none", padding: "1px 7px", borderRadius: radius.pill, background: color.accentSoft, color: color.accentStrong, fontSize: "0.66rem", fontWeight: 750, letterSpacing: "0.02em", lineHeight: 1.5 }}>
      {children}
    </span>
  );
}

/* ------------------------------ Layout ------------------------------ */

type Box = { node: MapNode; x: number; y: number; w: number; h: number; leaf: boolean };
type Size = { w: number; h: number; rowW: number };

function layout(roots: MapNode[]) {
  const sizes = new Map<MapNode, Size>();
  const split = (n: MapNode) => ({ leaves: n.children.filter((c) => !c.children.length), branches: n.children.filter((c) => c.children.length) });

  const measure = (n: MapNode): Size => {
    if (!n.children.length) return { w: NODE_W, h: NODE_H, rowW: 0 };
    const { leaves, branches } = split(n);
    const cols: { w: number; h: number }[] = [];
    if (leaves.length) cols.push({ w: NODE_W + INDENT, h: leaves.length * (LEAF_H + LEAF_GAP) - LEAF_GAP });
    for (const b of branches) cols.push(measure(b));
    const rowW = cols.reduce((a, c) => a + c.w, 0) + H_GAP * (cols.length - 1);
    const size = { w: Math.max(NODE_W, rowW), h: NODE_H + V_GAP + Math.max(...cols.map((c) => c.h)), rowW };
    sizes.set(n, size);
    return size;
  };

  const boxes: Box[] = [];
  const edges: string[] = [];
  /** Links between network gear (the backbone), drawn on top in the accent color. */
  const pathEdges: string[] = [];
  const place = (n: MapNode, x: number, y: number) => {
    const sz = sizes.get(n) ?? { w: NODE_W, h: NODE_H, rowW: 0 };
    const nx = x + (sz.w - NODE_W) / 2;
    boxes.push({ node: n, x: nx, y, w: NODE_W, h: NODE_H, leaf: false });
    if (!n.children.length) return;
    const { leaves, branches } = split(n);
    const px = nx + NODE_W / 2;
    const busY = y + NODE_H + V_GAP / 2;
    const top = y + NODE_H + V_GAP;
    let cx = x + (sz.w - sz.rowW) / 2;
    const drops: number[] = [];
    // Where backbone links leave the bus.
    const pathXs: number[] = [];
    if (leaves.length) {
      const spine = cx + 6;
      leaves.forEach((l, i) => {
        const ly = top + i * (LEAF_H + LEAF_GAP);
        boxes.push({ node: l, x: cx + INDENT, y: ly, w: NODE_W, h: LEAF_H, leaf: true });
        edges.push(`M${spine} ${ly + LEAF_H / 2}H${cx + INDENT}`);
        if (l.path) {
          pathXs.push(spine);
          pathEdges.push(`M${spine} ${busY}V${ly + LEAF_H / 2}H${cx + INDENT}`);
        }
      });
      edges.push(`M${spine} ${busY}V${top + (leaves.length - 1) * (LEAF_H + LEAF_GAP) + LEAF_H / 2}`);
      drops.push(spine);
      cx += NODE_W + INDENT + H_GAP;
    }
    for (const b of branches) {
      const bs = sizes.get(b)!;
      const bx = cx + bs.w / 2;
      edges.push(`M${bx} ${busY}V${top}`);
      if (b.path) {
        pathXs.push(bx);
        pathEdges.push(`M${bx} ${busY}V${top}`);
      }
      drops.push(bx);
      place(b, cx, top);
      cx += bs.w + H_GAP;
    }
    edges.push(`M${px} ${y + NODE_H}V${busY}`);
    const lo = Math.min(px, ...drops);
    const hi = Math.max(px, ...drops);
    if (hi > lo) edges.push(`M${lo} ${busY}H${hi}`);
    if (pathXs.length) pathEdges.push(`M${px} ${y + NODE_H}V${busY}M${Math.min(px, ...pathXs)} ${busY}H${Math.max(px, ...pathXs)}`);
  };

  let x = PAD;
  let height = 0;
  for (const r of roots) {
    const sz = measure(r);
    place(r, x, PAD);
    x += sz.w + ROOT_GAP;
    height = Math.max(height, sz.h);
  }
  return { boxes, edges, pathEdges, width: Math.max(x - ROOT_GAP + PAD, NODE_W + 2 * PAD), height: height + 2 * PAD };
}

/* ------------------------------ Map ------------------------------ */

const matches = (n: MapNode, q: string) => !q || [n.label, n.sub, ...(n.detail ?? [])].some((t) => t?.toLowerCase().includes(q));

function describe(n: MapNode): string {
  const parts = [n.label, n.badge, n.kind === "subnet" || n.kind === "group" ? null : (kindLabels[n.kind] ?? n.kind), n.status ? STATUS[n.status].label : null, n.sub];
  if (n.counts) parts.push(`${n.counts.total} devices, ${n.counts.down} down`);
  return parts.filter(Boolean).join(", ");
}

export function NetworkMap({ roots, emptyHint }: { roots: MapNode[]; emptyHint?: ReactNode }) {
  const { boxes, edges, pathEdges, width, height } = useMemo(() => layout(roots), [roots]);
  const viewport = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const [vp, setVp] = useState({ w: 900, h: 560 });
  const [q, setQ] = useState("");
  const [hover, setHover] = useState<Box | null>(null);
  const [list, setList] = useState(false);
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);

  /** Whole map in view (the Fit button), or, for the first view, no smaller than readable text allows. */
  const fit = useCallback(
    (readable = false) => {
      const whole = Math.min(1, Math.max(0.2, Math.min(vp.w / width, vp.h / height)));
      const k = readable ? Math.max(whole, Math.min(1, Math.max(0.8, vp.w / width))) : whole;
      setView({ k, x: Math.max(0, (vp.w - width * k) / 2), y: 0 });
    },
    [vp, width, height],
  );

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setVp({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [list]);
  // Fit when the data or the viewport size changes.
  useEffect(() => fit(true), [fit]);

  const zoomAt = useCallback((factor: number, cx: number, cy: number) => {
    setView((v) => {
      const k = Math.min(2, Math.max(0.2, v.k * factor));
      return { k, x: cx - ((cx - v.x) * k) / v.k, y: cy - ((cy - v.y) * k) / v.k };
    });
  }, []);

  // Ctrl/⌘ + wheel (and trackpad pinch, which arrives as ctrl+wheel) zooms; a plain wheel scrolls the page.
  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt, list]);

  const query = q.trim().toLowerCase();
  const hits = useMemo(() => (query ? boxes.filter((b) => matches(b.node, query)) : []), [boxes, query]);
  const focusFirst = () => {
    const b = hits[0];
    if (!b) return;
    setView((v) => ({ ...v, x: vp.w / 2 - (b.x + b.w / 2) * v.k, y: vp.h / 3 - (b.y + b.h / 2) * v.k }));
  };

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
  };
  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    if (!d.moved) {
      d.moved = true;
      setDragging(true);
      setHover(null);
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
  };
  const endDrag = () => {
    setDragging(false);
    // Keep `moved` until the click that follows a drag has been swallowed.
    setTimeout(() => (drag.current = null), 0);
  };

  if (!roots.length) return <div style={{ ...s.small, padding: space.lg, textAlign: "center" }}>{emptyHint ?? "Nothing to show yet."}</div>;

  const tooltip = hover && !dragging ? hover : null;
  const ctrl: CSSProperties = { display: "grid", placeItems: "center", width: 36, height: 36, border: `1px solid ${color.border}`, background: color.surface, color: color.ink, borderRadius: radius.sm, cursor: "pointer", fontSize: "1.1rem", fontWeight: 700, fontFamily: "inherit", boxShadow: shadow.card };

  return (
    <div style={s.stack(space.sm)}>
      <div style={{ ...s.row(space.sm), justifyContent: "space-between" }}>
        <div style={{ flex: "1 1 240px", maxWidth: 360 }}>
          <Input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), focusFirst())}
            placeholder="Find a device, IP or MAC…"
            aria-label="Find on the map"
          />
        </div>
        <div style={{ ...s.row(space.sm), fontSize: "0.85rem" }}>
          {query ? <span style={{ ...s.small, fontSize: "0.85rem" }}>{hits.length ? `${hits.length} found${list ? "" : " · Enter to jump"}` : "No matches"}</span> : null}
          <button type="button" onClick={() => setList((x) => !x)} aria-pressed={list} style={{ ...ctrl, width: "auto", padding: "0 14px", fontSize: "0.88rem", fontWeight: 650 }}>
            {list ? "Show as map" : "Show as list"}
          </button>
        </div>
      </div>

      {list ? (
        <div style={{ border: `1px solid ${color.border}`, borderRadius: radius.lg, background: color.surface, padding: "8px 12px" }}>
          <Outline nodes={roots} query={query} />
        </div>
      ) : (
        <div
          ref={viewport}
          role="group"
          aria-label="Network map. Drag to move, Control and scroll to zoom. Show as list for a text version."
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onClickCapture={(e) => {
            if (drag.current?.moved) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          style={{
            position: "relative",
            height: "min(72vh, 760px)",
            minHeight: 420,
            overflow: "hidden",
            borderRadius: radius.lg,
            border: `1px solid ${color.border}`,
            background: `radial-gradient(circle, ${mix(color.borderStrong, 28)} 1px, transparent 1.2px) 0 0 / 22px 22px, ${color.subtle}`,
            cursor: dragging ? "grabbing" : "grab",
            touchAction: "none",
            userSelect: "none",
          }}
        >
          <div style={{ position: "absolute", left: 0, top: 0, width, height, transformOrigin: "0 0", transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
            <svg width={width} height={height} style={{ position: "absolute", inset: 0, overflow: "visible" }} aria-hidden="true">
              <path d={edges.join("")} fill="none" strokeWidth={1.5} strokeOpacity={0.7} style={{ stroke: color.borderStrong }} />
              {pathEdges.length ? <path d={pathEdges.join("")} fill="none" strokeWidth={2.5} strokeLinejoin="round" style={{ stroke: color.accent }} /> : null}
            </svg>
            {boxes.map((b) => (
              <MapCard key={b.node.id} box={b} dim={Boolean(query) && !matches(b.node, query)} hit={Boolean(query) && matches(b.node, query)} onHover={setHover} />
            ))}
          </div>

          {tooltip ? <Tooltip box={tooltip} view={view} vp={vp} /> : null}

          <div style={{ position: "absolute", right: 12, top: 12, ...s.stack(6) }}>
            <button type="button" aria-label="Zoom in" onClick={() => zoomAt(1.25, vp.w / 2, vp.h / 2)} style={ctrl}>
              +
            </button>
            <button type="button" aria-label="Zoom out" onClick={() => zoomAt(0.8, vp.w / 2, vp.h / 2)} style={ctrl}>
              −
            </button>
            <button type="button" aria-label="Fit the map to the window" onClick={() => fit()} style={{ ...ctrl, fontSize: "0.7rem" }}>
              FIT
            </button>
          </div>
          <div style={{ position: "absolute", left: 12, bottom: 10, ...s.small, fontSize: "0.75rem", background: mix(color.surface, 85), padding: "2px 8px", borderRadius: radius.sm }}>
            Drag to move · Ctrl + scroll to zoom
          </div>
        </div>
      )}
    </div>
  );
}

function MapCard({ box, dim, hit, onHover }: { box: Box; dim: boolean; hit: boolean; onHover: (b: Box | null) => void }) {
  const [over, setOver] = useState(false);
  const n = box.node;
  const group = n.kind === "subnet" || n.kind === "group";
  const down = n.status === "down";
  const tagged = Boolean(n.badge);
  const style: CSSProperties = {
    position: "absolute",
    left: box.x,
    top: box.y,
    width: box.w,
    height: box.h,
    boxSizing: "border-box",
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: box.leaf ? "0 10px" : "0 12px",
    borderRadius: box.leaf ? radius.md : 12,
    border: `${hit || down || tagged ? 2 : 1}px ${n.kind === "group" ? "dashed" : "solid"} ${hit ? color.accentStrong : down ? color.bad : tagged ? color.accent : over ? color.borderStrong : color.border}`,
    background: down ? color.badBg : group ? color.surface : color.surface,
    boxShadow: over ? shadow.raised : box.leaf ? "none" : shadow.card,
    color: color.text,
    textDecoration: "none",
    opacity: dim ? 0.28 : 1,
    transform: over ? "translateY(-2px)" : "none",
    transition: "transform 160ms cubic-bezier(0.2, 0.7, 0.2, 1), box-shadow 180ms ease, border-color 150ms ease, opacity 150ms ease",
    cursor: n.href ? "pointer" : "default",
  };
  const iconTint = down ? color.bad : group || tagged ? color.accentStrong : color.text;
  const body = (
    <>
      <span style={{ display: "grid", placeItems: "center", width: box.leaf ? 28 : 34, height: box.leaf ? 28 : 34, flex: "none", borderRadius: radius.sm, background: down ? mix(color.bad, 12) : group || tagged ? color.accentSoft : color.sunken, color: iconTint }}>
        <KindIcon kind={n.kind} size={box.leaf ? 16 : 19} />
      </span>
      <span style={{ ...s.stack(1), minWidth: 0, flex: 1 }}>
        <span style={{ fontWeight: 700, fontSize: box.leaf ? "0.85rem" : "0.92rem", color: color.ink, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", fontFamily: group && n.kind === "subnet" ? "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" : undefined }}>{n.label}</span>
        {n.sub || n.counts ? (
          <span style={{ display: "flex", alignItems: "center", gap: 5, minWidth: 0 }}>
            {n.badge ? <Badge>{n.badge}</Badge> : null}
            <span style={{ fontSize: "0.74rem", color: color.muted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {group && n.counts ? `${n.counts.total} device${n.counts.total === 1 ? "" : "s"}${n.counts.down ? ` · ${n.counts.down} down` : ""}${n.sub ? ` · ${n.sub}` : ""}` : n.sub}
            </span>
          </span>
        ) : null}
      </span>
      {n.status ? (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 5, flex: "none" }}>
          {down ? <span style={{ fontSize: "0.7rem", fontWeight: 700, color: color.bad }}>Down</span> : null}
          <Dot status={n.status} />
        </span>
      ) : group && n.counts?.down ? (
        <span style={{ fontSize: "0.7rem", fontWeight: 700, color: color.bad, flex: "none" }}>{n.counts.down} down</span>
      ) : null}
    </>
  );
  const handlers = {
    onPointerEnter: (e: RPointerEvent) => {
      if (e.pointerType !== "mouse") return;
      setOver(true);
      onHover(box);
    },
    onPointerLeave: () => {
      setOver(false);
      onHover(null);
    },
  };
  return n.href ? (
    <Link href={n.href} aria-label={describe(n)} style={style} draggable={false} {...handlers}>
      {body}
    </Link>
  ) : (
    <div role="img" aria-label={describe(n)} style={style} {...handlers}>
      {body}
    </div>
  );
}

function Tooltip({ box, view, vp }: { box: Box; view: { x: number; y: number; k: number }; vp: { w: number; h: number } }) {
  const n = box.node;
  const lines = [n.kind === "subnet" ? "Subnet" : n.kind === "group" ? null : (kindLabels[n.kind] ?? n.kind), n.status ? STATUS[n.status].label : null, ...(n.detail ?? [])].filter(Boolean) as string[];
  if (n.counts) lines.push(`${n.counts.up} up · ${n.counts.down} down · ${n.counts.total} total`);
  const left = Math.min(Math.max(8, (box.x + box.w) * view.k + view.x + 10), vp.w - 250);
  const top = Math.min(Math.max(8, box.y * view.k + view.y), vp.h - 30 - lines.length * 20);
  return (
    <div role="tooltip" style={{ position: "absolute", left, top, width: 236, pointerEvents: "none", background: color.surface, border: `1px solid ${color.border}`, borderRadius: radius.md, boxShadow: shadow.raised, padding: "10px 12px", fontSize: "0.82rem", ...s.stack(3) }}>
      <strong style={{ color: color.ink, overflowWrap: "anywhere" }}>{n.label}</strong>
      {lines.map((l, i) => (
        <span key={i} style={{ color: color.muted, overflowWrap: "anywhere" }}>
          {l}
        </span>
      ))}
    </div>
  );
}

/** The same tree as nested lists: for phones, screen readers and copying. */
function Outline({ nodes, query, depth = 0 }: { nodes: MapNode[]; query: string; depth?: number }) {
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: depth ? "0 0 0 22px" : 0, borderLeft: depth ? `1px solid ${color.border}` : "none", marginLeft: depth ? 8 : 0 }}>
      {nodes.map((n) => {
        const hit = query && matches(n, query);
        return (
          <li key={n.id} style={{ padding: "3px 0" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, minHeight: 34, padding: "2px 8px", borderRadius: radius.sm, background: hit ? color.accentSoft : "transparent" }}>
              <span style={{ color: n.status === "down" ? color.bad : color.muted }}>
                <KindIcon kind={n.kind} size={16} />
              </span>
              {n.href ? (
                <Link href={n.href} style={{ color: color.ink, fontWeight: 650, textDecoration: "none" }}>
                  {n.label}
                </Link>
              ) : (
                <strong style={{ color: color.ink }}>{n.label}</strong>
              )}
              {n.badge ? <Badge>{n.badge}</Badge> : null}
              {n.status ? (
                <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: "0.78rem", color: n.status === "down" ? color.bad : color.muted, fontWeight: n.status === "down" ? 700 : 500 }}>
                  <Dot status={n.status} />
                  {STATUS[n.status].label}
                </span>
              ) : null}
              {n.sub ? <span style={{ ...s.small, fontSize: "0.8rem" }}>{n.sub}</span> : null}
              {n.counts && !n.status ? <span style={{ ...s.small, fontSize: "0.8rem" }}>{`${n.counts.total} devices${n.counts.down ? `, ${n.counts.down} down` : ""}`}</span> : null}
            </div>
            {n.children.length ? <Outline nodes={n.children} query={query} depth={depth + 1} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

export function MapLegend({ backbone = false }: { backbone?: boolean }) {
  return (
    <div style={{ ...s.row(space.md), ...s.small, fontSize: "0.82rem" }}>
      {(Object.keys(STATUS) as MapStatus[]).map((k) => (
        <span key={k} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <Dot status={k} />
          {STATUS[k].label}
        </span>
      ))}
      {backbone ? (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <span aria-hidden="true" style={{ width: 18, height: 3, borderRadius: 2, background: color.accent }} />
          Links between switches and APs
        </span>
      ) : null}
    </div>
  );
}
