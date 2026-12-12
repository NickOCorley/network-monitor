"use client";

/**
 * Interface traffic, master/detail: a compact, filterable list of interfaces beside the traffic
 * chart, so picking an interface and reading its graph happen in one place. On narrow screens the
 * list wraps above the chart. Up/Down arrows in the list step through interfaces.
 *
 * The chart itself is server-rendered (it needs the interface's samples) and passed in as children;
 * picking an interface swaps the URL's `if` without adding a history entry.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { setInterfaceWatch } from "@/app/(app)/actions";
import { Spinner } from "@/components/interactive";
import { bps, speed } from "@/lib/format";
import { color, font, mix, radius, s, space } from "@/ui/theme";
import { scrollbarThumb, scrollbarThumbActive } from "./scroll";

export type IfRow = {
  id: number;
  name: string;
  alias: string;
  up: boolean;
  adminUp: boolean;
  speedMbps: number | null;
  inBps: number | null;
  outBps: number | null;
  errors: number;
  /** Alerts: a person's choice, or null for automatic; and what that comes to. */
  watch: boolean | null;
  watched: boolean;
  duplex: "half" | "full" | null;
};

type Filter = "all" | "up";

export function InterfaceTraffic({
  rows,
  chosenId,
  hrefFor,
  spare,
  children,
}: {
  rows: IfRow[];
  chosenId: number | null;
  /** URL per interface id (a function can't cross from a server component, so a map). */
  hrefFor: Record<number, string>;
  /** Unused port channels/tunnels: how many, whether they're listed, and the link that toggles them. */
  spare: { count: number; shown: boolean; href: string } | null;
  /** The chart for the chosen interface. */
  children: ReactNode;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [pendingId, setPendingId] = useState<number | null>(null);
  const [listHover, setListHover] = useState(false);
  const [isPending, startTransition] = useTransition();
  const listRef = useRef<HTMLDivElement>(null);

  const q = query.trim().toLowerCase();
  const visible = rows.filter((r) => (filter === "all" || r.up) && (!q || r.name.toLowerCase().includes(q) || r.alias.toLowerCase().includes(q)));
  const chosen = rows.find((r) => r.id === chosenId) ?? null;
  const nUp = rows.filter((r) => r.up).length;

  const pick = (id: number) => {
    if (id === chosenId) return;
    setPendingId(id);
    startTransition(() => router.replace(hrefFor[id]!, { scroll: false }));
  };
  useEffect(() => {
    if (!isPending) setPendingId(null);
  }, [isPending]);

  // Bring the chosen row into view inside the list (never the page), only when it's out of view:
  // on load, or after stepping with the arrow keys. A clicked row is already visible, so the list
  // stays where it is.
  const reveal = (id: number | null, center: boolean) => {
    const list = listRef.current;
    const el = list?.querySelector<HTMLElement>(`[data-if="${id}"]`);
    if (!list || !el) return;
    const l = list.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top >= l.top && r.bottom <= l.bottom) return;
    if (center) list.scrollTop += r.top - l.top - (l.height - r.height) / 2;
    else list.scrollTop += r.top < l.top ? r.top - l.top : r.bottom - l.bottom;
  };
  const firstReveal = useRef(true);
  useEffect(() => {
    reveal(chosenId, firstReveal.current);
    firstReveal.current = false;
  }, [chosenId]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    if (!visible.length) return;
    e.preventDefault();
    const cur = visible.findIndex((r) => r.id === (pendingId ?? chosenId));
    const next = cur < 0 ? 0 : Math.min(visible.length - 1, Math.max(0, cur + (e.key === "ArrowDown" ? 1 : -1)));
    const row = visible[next]!;
    pick(row.id);
    listRef.current?.querySelector<HTMLElement>(`[data-if="${row.id}"]`)?.focus({ preventScroll: true });
    reveal(row.id, false);
  };

  const onClick = (e: MouseEvent, id: number) => {
    // Let modified clicks open a new tab as usual.
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    pick(id);
  };

  const chip = (f: Filter, label: string) => (
    <button
      type="button"
      aria-pressed={filter === f}
      onClick={() => setFilter(f)}
      style={{
        padding: "4px 10px",
        borderRadius: radius.pill,
        border: `1px solid ${filter === f ? color.accent : color.border}`,
        background: filter === f ? color.accentSoft : "transparent",
        color: filter === f ? color.accentStrong : color.muted,
        fontSize: "0.8rem",
        fontWeight: 650,
        cursor: "pointer",
        whiteSpace: "nowrap",
      }}
    >
      {label}
    </button>
  );

  const LIST_HEIGHT = 360;

  return (
    <div style={{ display: "flex", flexWrap: "wrap", alignItems: "stretch" }}>
      {/* Interface list */}
      <div style={{ flex: "1 1 280px", maxWidth: "100%", minWidth: 0, display: "flex", flexDirection: "column", borderRight: `1px solid ${color.border}`, borderBottom: `1px solid ${color.border}`, marginRight: -1, marginBottom: -1 }}>
        <div style={{ ...s.stack(space.sm), padding: "12px 14px", borderBottom: `1px solid ${color.border}`, background: color.subtle }}>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by name or description"
            aria-label="Filter interfaces"
            style={{ width: "100%", boxSizing: "border-box", padding: "7px 10px", borderRadius: radius.sm, border: `1px solid ${color.borderStrong}`, background: color.field, color: color.ink, fontSize: "0.88rem" }}
          />
          <div style={{ ...s.row(6) }}>
            {chip("all", `All ${rows.length}`)}
            {chip("up", `Up ${nUp}`)}
            {spare ? (
              <Link href={spare.href} scroll={false} style={{ marginLeft: "auto", fontSize: "0.8rem", fontWeight: 600, color: color.accentStrong, whiteSpace: "nowrap" }} title={`${spare.count} unused port channel${spare.count === 1 ? "" : "s"} and tunnels`}>
                {spare.shown ? `Hide ${spare.count} unused` : `+${spare.count} unused`}
              </Link>
            ) : null}
          </div>
        </div>
        <div ref={listRef} role="group" aria-label="Interfaces (Up and Down arrows step through them)" onKeyDown={onKey}
          onPointerEnter={() => setListHover(true)}
          onPointerLeave={() => setListHover(false)}
          style={{
            position: "relative",
            overflowY: "auto",
            maxHeight: LIST_HEIGHT,
            flex: 1,
            // Themed scrollbar (standard properties, so no stylesheet): a thin thumb in the theme's
            // muted tone on a sunken track, picking up the accent while the pointer is over the list.
            scrollbarWidth: "thin",
            scrollbarColor: `${listHover ? scrollbarThumbActive : scrollbarThumb} ${color.sunken}`,
            scrollbarGutter: "stable",
            transition: "scrollbar-color 150ms ease",
          }}
        >
          {visible.length ? (
            visible.map((r) => {
              const sel = r.id === chosenId;
              const loading = r.id === pendingId && isPending;
              const dot = !r.adminUp ? color.borderStrong : r.up ? color.ok : color.faint;
              return (
                <Link
                  key={r.id}
                  data-if={r.id}
                  href={hrefFor[r.id]!}
                  scroll={false}
                  aria-current={sel ? "true" : undefined}
                  tabIndex={sel || (!chosen && r === visible[0]) ? 0 : -1}
                  onClick={(e) => onClick(e, r.id)}
                  title={`${r.name}${r.alias ? ` · ${r.alias}` : ""} · ${!r.adminUp ? "Disabled" : r.up ? `Up${r.speedMbps ? ` at ${speed(r.speedMbps)}` : ""}` : "Down"}`}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "10px minmax(0, 1fr) auto",
                    alignItems: "center",
                    columnGap: 10,
                    padding: "7px 14px",
                    borderBottom: `1px solid ${color.border}`,
                    borderLeft: `3px solid ${sel ? color.accent : "transparent"}`,
                    background: sel ? color.accentSoft : loading ? mix(color.accentSoft, 50) : "transparent",
                    color: color.ink,
                    textDecoration: "none",
                    outlineOffset: -2,
                  }}
                >
                  <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: dot }} />
                  <span style={{ minWidth: 0 }}>
                    <span style={{ display: "block", fontFamily: font.mono, fontSize: "0.84rem", fontWeight: sel ? 700 : 550, color: sel ? color.accentStrong : color.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.name}</span>
                    {r.alias ? <span style={{ display: "block", fontSize: "0.76rem", color: color.muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.alias}</span> : null}
                  </span>
                  <span style={{ textAlign: "right", fontSize: "0.74rem", color: color.muted, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", lineHeight: 1.35 }}>
                    {loading ? (
                      <Spinner size={14} />
                    ) : r.up ? (
                      <>
                        <span style={{ display: "block" }}>↓ {bps(r.inBps)}</span>
                        <span style={{ display: "block" }}>↑ {bps(r.outBps)}</span>
                      </>
                    ) : (
                      <span>{r.adminUp ? "Down" : "Off"}</span>
                    )}
                  </span>
                </Link>
              );
            })
          ) : (
            <p style={{ ...s.small, padding: "14px" }}>No interfaces match.</p>
          )}
        </div>
      </div>

      {/* Chart for the chosen interface */}
      <div style={{ flex: "999 1 460px", minWidth: 0, ...s.stack(space.md), padding: 18, opacity: isPending ? 0.6 : 1, transition: "opacity 150ms ease" }}>
        {chosen ? (
          <>
            <div style={s.stack(4)}>
              <div style={{ ...s.row(space.sm) }}>
                <strong style={{ fontFamily: font.mono, color: color.ink, fontSize: "1rem" }}>{chosen.name}</strong>
                {chosen.alias ? <span style={{ color: color.text }}>{chosen.alias}</span> : null}
              </div>
              <div style={{ ...s.row(space.md), ...s.small, fontSize: "0.84rem" }}>
                <span style={{ color: !chosen.adminUp ? color.muted : chosen.up ? color.ok : color.muted, fontWeight: 650 }}>{!chosen.adminUp ? "Disabled" : chosen.up ? "Up" : "Down"}</span>
                {chosen.up && chosen.speedMbps ? <span>{speed(chosen.speedMbps)}{chosen.duplex === "half" ? <strong style={{ color: color.warn }}> half duplex</strong> : null}</span> : null}
                {chosen.up ? (
                  <span style={{ fontVariantNumeric: "tabular-nums" }}>
                    Now: in {bps(chosen.inBps)}, out {bps(chosen.outBps)}
                  </span>
                ) : null}
                <span style={{ color: chosen.errors ? color.bad : undefined }}>{chosen.errors ? `${chosen.errors} errors` : "No errors"}</span>
              </div>
              <WatchControl key={chosen.id} row={chosen} />
            </div>
            {children}
          </>
        ) : (
          <p style={s.small}>Pick an interface to see its traffic.</p>
        )}
      </div>
    </div>
  );
}

const watchOptions: { value: "auto" | "on" | "off"; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "on", label: "On" },
  { value: "off", label: "Off" },
];

/** Alerts for the chosen port: automatic (described ports and LAGs), always, or never. */
function WatchControl({ row }: { row: IfRow }) {
  const [pending, start] = useTransition();
  const current = row.watch === null ? "auto" : row.watch ? "on" : "off";
  const set = (v: "auto" | "on" | "off") => start(() => setInterfaceWatch(row.id, v === "auto" ? null : v === "on"));
  const note = row.watch === null ? (row.watched ? "On, because the port has a description or is a LAG." : "Off: no description, so it's treated as an access port.") : null;
  return (
    <div style={{ ...s.row(space.sm), ...s.small, fontSize: "0.82rem", alignItems: "center" }} role="group" aria-label={`Alerts for ${row.name}`}>
      <span style={{ fontWeight: 650, color: color.ink }}>Alerts</span>
      <span style={{ display: "inline-flex", border: `1px solid ${color.border}`, borderRadius: radius.pill, overflow: "hidden", opacity: pending ? 0.6 : 1 }}>
        {watchOptions.map((o) => (
          <button
            key={o.value}
            type="button"
            disabled={pending}
            aria-pressed={current === o.value}
            onClick={() => set(o.value)}
            style={{
              border: 0,
              padding: "3px 11px",
              fontSize: "0.8rem",
              fontWeight: 650,
              cursor: pending ? "default" : "pointer",
              background: current === o.value ? color.accentSoft : "transparent",
              color: current === o.value ? color.accentStrong : color.muted,
            }}
          >
            {o.label}
          </button>
        ))}
      </span>
      {note ? <span>{note}</span> : null}
    </div>
  );
}
