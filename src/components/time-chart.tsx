"use client";

/**
 * Line chart over time: one to six series, a crosshair + tooltip that reads every series at the
 * hovered time, optional "no reply" markers, a legend for 2+ series and a table view.
 * Series colors are the validated categorical slots in fixed order; status red is only
 * used for the no-reply markers, which always come with a legend label.
 */
import { useLayoutEffect, useRef, useState, useEffect } from "react";
import { bps, ms } from "@/lib/format";
import { color, font, radius, s, shadow, space } from "@/ui/theme";
import { scrollArea } from "./scroll";

/** Validated categorical slots 1–6 (blue, orange, aqua, yellow, magenta, green), each stepped for dark mode. */
export const SERIES_COLORS = [
  "light-dark(#257de0, #338ced)",
  "light-dark(#f47230, #e76624)",
  "light-dark(#00b894, #00a888)",
  "light-dark(#f2a600, #d28e05)",
  "light-dark(#ee7fac, #e24d8b)",
  "light-dark(#008a17, #0aac23)",
] as const;

export type Series = { name: string; values: (number | null)[] };

const PAD = { l: 64, r: 14, t: 12, b: 26 };

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  const f = v / exp;
  const nice = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return nice * exp;
}

const timeFmt = (t: number, longRange: boolean) =>
  new Date(t).toLocaleString(undefined, longRange ? { weekday: "short", hour: "2-digit", minute: "2-digit" } : { hour: "2-digit", minute: "2-digit" });

export function TimeChart({
  times,
  series,
  unit,
  failures,
  height = 220,
  label,
  max: fixedMax,
}: {
  times: number[];
  series: Series[];
  /** Value formatting (a function can't cross from a server component). */
  unit: "ms" | "bps" | "pct" | "celsius";
  /** Fixed top of the scale (100 for percentages), instead of fitting the data. */
  max?: number;
  /** Per-time count of failed checks; > 0 draws a marker on the baseline. */
  failures?: number[];
  height?: number;
  /** Accessible description of the chart. */
  label: string;
}) {
  const format = (v: number) => (unit === "ms" ? ms(v) : unit === "bps" ? bps(v) : unit === "pct" ? `${Number(v.toFixed(v < 10 ? 1 : 0))}%` : `${Math.round(v)} °C`);
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  // Time labels use the browser's time zone, so they're drawn after hydration (the server's may differ).
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([e]) => e && setWidth(e.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (times.length < 2) {
    return <p style={{ ...s.small, padding: "24px 0", textAlign: "center" }}>Not enough data yet. Charts fill in as checks run.</p>;
  }

  const t0 = times[0]!;
  const t1 = times[times.length - 1]!;
  const longRange = t1 - t0 > 36 * 3600_000;
  // Four gridline steps of a round size (1, 2, 2.5, 5 × 10ⁿ), so every tick label is a round number.
  const dataMax = Math.max(0, ...series.flatMap((x) => x.values.filter((v): v is number => v !== null)));
  const step = fixedMax && dataMax <= fixedMax ? fixedMax / 4 : niceMax((dataMax * 1.05) / 4);
  const max = step * 4;
  const innerW = Math.max(10, width - PAD.l - PAD.r);
  const innerH = height - PAD.t - PAD.b;
  const x = (t: number) => PAD.l + ((t - t0) / (t1 - t0 || 1)) * innerW;
  const y = (v: number) => PAD.t + innerH - (v / max) * innerH;

  const pathFor = (values: (number | null)[]) => {
    let d = "";
    let pen = false;
    values.forEach((v, i) => {
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${x(times[i]!).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };

  const ticks = [0, 1, 2, 3, 4].map((i) => i * step);
  const xTickCount = Math.max(2, Math.min(6, Math.floor(innerW / 110)));
  const xTicks = Array.from({ length: xTickCount }, (_, i) => t0 + ((t1 - t0) * i) / (xTickCount - 1));
  const hasFailures = failures?.some((f) => f > 0);
  const showLegend = series.length >= 2 || hasFailures;

  const onMove = (clientX: number) => {
    const rect = wrap.current?.getBoundingClientRect();
    if (!rect) return;
    const t = t0 + ((clientX - rect.left - PAD.l) / innerW) * (t1 - t0);
    let best = 0;
    for (let i = 1; i < times.length; i++) if (Math.abs(times[i]! - t) < Math.abs(times[best]! - t)) best = i;
    setHover(best);
  };

  const hx = hover !== null ? x(times[hover]!) : 0;
  const tooltipLeft = hover !== null ? Math.min(Math.max(hx + 12, 0), width - 190) : 0;

  return (
    <div style={s.stack(space.sm)}>
      {showLegend ? (
        <div style={{ ...s.row(space.md), fontSize: "0.85rem", color: color.text }}>
          {series.map((sr, i) => (
            <span key={sr.name} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span aria-hidden="true" style={{ width: 14, height: 3, borderRadius: 2, background: SERIES_COLORS[i] }} />
              {sr.name}
            </span>
          ))}
          {hasFailures ? (
            <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span aria-hidden="true" style={{ width: 3, height: 12, borderRadius: 2, background: color.bad }} />
              No reply
            </span>
          ) : null}
        </div>
      ) : null}

      <div
        ref={wrap}
        style={{ position: "relative", width: "100%", touchAction: "pan-y" }}
        onPointerMove={(e) => onMove(e.clientX)}
        onPointerLeave={() => setHover(null)}
      >
        <svg width={width} height={height} role="img" aria-label={label} style={{ display: "block", overflow: "visible" }}>
          {ticks.map((v) => (
            <g key={v}>
              <line x1={PAD.l} x2={width - PAD.r} y1={y(v)} y2={y(v)} strokeWidth={1} style={{ stroke: color.border }} />
              <text x={PAD.l - 8} y={y(v)} dy="0.32em" textAnchor="end" fontSize={11} style={{ fill: color.muted, fontFamily: font.body }}>
                {format(v)}
              </text>
            </g>
          ))}
          {xTicks.map((t, i) => (
            <text key={t} x={x(t)} y={height - 6} textAnchor={i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle"} fontSize={11} style={{ fill: color.muted, fontFamily: font.body }}>
              {mounted ? timeFmt(t, longRange) : null}
            </text>
          ))}
          {failures?.map((f, i) =>
            f > 0 ? <rect key={i} x={x(times[i]!) - 1.5} y={PAD.t + innerH - 10} width={3} height={10} rx={1.5} style={{ fill: color.bad }} /> : null,
          )}
          {series.map((sr, i) => (
            <path key={sr.name} d={pathFor(sr.values)} fill="none" strokeWidth={2} style={{ stroke: SERIES_COLORS[i] }} strokeLinejoin="round" strokeLinecap="round" />
          ))}
          {hover !== null ? (
            <g>
              <line x1={hx} x2={hx} y1={PAD.t} y2={PAD.t + innerH} strokeWidth={1} style={{ stroke: color.borderStrong }} />
              {series.map((sr, i) => {
                const v = sr.values[hover];
                return v === null || v === undefined ? null : <circle key={sr.name} cx={hx} cy={y(v)} r={4.5} strokeWidth={2} style={{ fill: SERIES_COLORS[i], stroke: color.surface }} />;
              })}
            </g>
          ) : null}
        </svg>

        {hover !== null ? (
          <div
            role="status"
            style={{
              position: "absolute",
              top: 4,
              left: tooltipLeft,
              minWidth: 160,
              padding: "8px 10px",
              background: color.surface,
              border: `1px solid ${color.border}`,
              borderRadius: radius.sm,
              boxShadow: shadow.raised,
              fontSize: "0.82rem",
              pointerEvents: "none",
              ...s.stack(3),
            }}
          >
            <strong style={{ color: color.ink }}>{new Date(times[hover]!).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}</strong>
            {series.map((sr, i) => (
              <span key={sr.name} style={{ display: "flex", alignItems: "center", gap: 6, color: color.text }}>
                <span aria-hidden="true" style={{ width: 10, height: 3, borderRadius: 2, background: SERIES_COLORS[i] }} />
                {sr.name}: <strong style={{ fontVariantNumeric: "tabular-nums" }}>{sr.values[hover] === null ? "—" : format(sr.values[hover]!)}</strong>
              </span>
            ))}
            {failures && failures[hover]! > 0 ? <span style={{ color: color.bad, fontWeight: 650 }}>{failures[hover]} check(s) got no reply</span> : null}
          </div>
        ) : null}
      </div>

      <details>
        <summary style={{ ...s.small, cursor: "pointer", width: "fit-content" }}>Show as table</summary>
        <div style={{ maxHeight: 260, overflowY: "auto", ...scrollArea, marginTop: space.sm }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.82rem" }}>
            <thead>
              <tr>
                <th style={{ textAlign: "left", padding: "4px 8px", color: color.muted }}>Time</th>
                {series.map((sr) => (
                  <th key={sr.name} style={{ textAlign: "right", padding: "4px 8px", color: color.muted }}>
                    {sr.name}
                  </th>
                ))}
                {failures ? <th style={{ textAlign: "right", padding: "4px 8px", color: color.muted }}>No reply</th> : null}
              </tr>
            </thead>
            <tbody>
              {times
                .map((t, i) => ({ t, i }))
                .reverse()
                .map(({ t, i }) => (
                  <tr key={t} style={{ borderTop: `1px solid ${color.border}` }}>
                    <td style={{ padding: "4px 8px" }}>{mounted ? new Date(t).toLocaleString() : null}</td>
                    {series.map((sr) => (
                      <td key={sr.name} style={{ padding: "4px 8px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                        {sr.values[i] === null ? "—" : format(sr.values[i]!)}
                      </td>
                    ))}
                    {failures ? <td style={{ padding: "4px 8px", textAlign: "right" }}>{failures[i] || ""}</td> : null}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
