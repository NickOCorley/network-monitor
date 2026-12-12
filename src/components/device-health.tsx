/**
 * Device health from SNMP: headline tiles (CPU, memory, system temperature), CPU/memory and
 * temperature charts, then disks, storage (RAID groups, volumes, file systems), UPS, printer
 * supplies and fans.
 * Server-rendered; the charts are the client TimeChart. Status is never color alone: each problem
 * carries a word ("Abnormal", "92% full").
 */
import type { CSSProperties, ReactNode } from "react";
import type { DeviceMetric, MetricStatus } from "@/db/schema";
import { Badge } from "@/ui/components";
import { TimeChart, type Series } from "@/components/time-chart";
import { bytes } from "@/lib/format";
import { color, font, mix, radius, s, space } from "@/ui/theme";
import { scrollArea } from "@/components/scroll";

export type HealthChart = { times: number[]; series: Series[] };

const tone = (st: MetricStatus) => (st === "bad" ? "bad" : st === "warn" ? "warn" : st === "ok" ? "ok" : "neutral");
const toneColor = (st: MetricStatus) => (st === "bad" ? color.bad : st === "warn" ? color.warn : color.accent);
const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v)}%`);
const celsius = (v: number | null) => (v === null ? "—" : `${Math.round(v)} °C`);
const minutes = (v: number | null) => (v === null ? "—" : v >= 120 ? `${Math.floor(v / 60)} h ${Math.round(v % 60)} min` : `${Math.round(v)} min`);

/** One problem in a few words, for the banner. */
function problemText(p: DeviceMetric): string {
  const name = `${p.group === "ups" ? `UPS ${p.label.toLowerCase()}` : p.label}${p.detail && p.group === "disk" ? ` (${p.detail.split(" · ")[0]})` : ""}`;
  if (p.group === "supply") return `${name}: ${p.value === null ? p.statusText : `${pct(p.value)} ${p.detail === "waste" ? "full" : "left"}`}`;
  if (p.unit === "min") return `${name}: ${minutes(p.value)}`;
  if (p.group === "ups" && p.unit === "%") return `${name}: ${pct(p.value)}`;
  return `${name}: ${p.statusText && !/^(good|ready)$/i.test(p.statusText) ? p.statusText : p.unit === "%" ? `${pct(p.value)} full` : p.unit === "C" ? celsius(p.value) : p.unit === "rpm" ? "fan stopped" : "check it"}`;
}

function Meter({ value, status, label }: { value: number | null; status: MetricStatus; label: string }) {
  return (
    <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value === null ? undefined : Math.round(value)} style={{ display: "block", height: 6, borderRadius: radius.pill, background: color.sunken, overflow: "hidden" }}>
      <span style={{ display: "block", height: "100%", width: `${Math.max(0, Math.min(100, value ?? 0))}%`, borderRadius: radius.pill, background: toneColor(status) }} />
    </span>
  );
}

function Tile({ label, value, sub, meter }: { label: string; value: ReactNode; sub?: ReactNode; meter?: ReactNode }) {
  return (
    <div style={{ ...s.stack(6), padding: "12px 14px", border: `1px solid ${color.border}`, borderRadius: radius.md, background: color.surface, minWidth: 0 }}>
      <span style={{ ...s.small, fontSize: "0.8rem", fontWeight: 650 }}>{label}</span>
      <span style={{ fontSize: "1.5rem", fontWeight: 750, color: color.ink, lineHeight: 1.1, fontVariantNumeric: "tabular-nums" }}>{value}</span>
      {meter}
      {sub ? <span style={{ ...s.small, fontSize: "0.78rem" }}>{sub}</span> : null}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section style={s.stack(space.sm)}>
      <h3 style={{ ...s.eyebrow, color: color.muted, fontSize: "0.72rem", margin: 0 }}>{title}</h3>
      {children}
    </section>
  );
}

const cell: CSSProperties = { padding: "8px 10px", borderTop: `1px solid ${color.border}`, fontSize: "0.88rem", verticalAlign: "middle" };
const head: CSSProperties = { ...cell, borderTop: "none", ...s.small, fontSize: "0.72rem", fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em", textAlign: "left", whiteSpace: "nowrap" };

/** The device's own word for its state, as a badge, or a plain status word when it has none. */
function StateBadge({ m }: { m: DeviceMetric }) {
  const word = m.statusText || (m.status === "ok" ? "OK" : m.status === "warn" ? "Attention" : m.status === "bad" ? "Problem" : "Unknown");
  return <Badge tone={tone(m.status)}>{word}</Badge>;
}

export function DeviceHealth({ metrics, usage, temps, rangeLabel }: { metrics: DeviceMetric[]; usage: HealthChart; temps: HealthChart; rangeLabel: string }) {
  const by = (g: DeviceMetric["group"]) => metrics.filter((m) => m.group === g);
  const cpu = by("cpu")[0];
  const mem = by("memory")[0];
  const swap = by("swap")[0];
  const sysTemp = by("temperature").find((m) => m.key === "temp:system") ?? by("temperature")[0];
  const disks = by("disk");
  const storage = [...by("raid"), ...by("volume"), ...by("filesystem")];
  const fans = by("fan");
  const upsBy = (k: string) => metrics.find((m) => m.key === `ups:${k}`);
  const printerState = by("printer")[0];
  const supplies = by("supply");
  const problems = metrics.filter((m) => m.status === "warn" || m.status === "bad");

  return (
    <div style={s.stack(space.lg)}>
      {problems.length ? (
        <div role="status" style={{ ...s.stack(4), padding: "10px 14px", borderRadius: radius.md, border: `1px solid ${mix(problems.some((p) => p.status === "bad") ? color.bad : color.warn, 35)}`, background: problems.some((p) => p.status === "bad") ? color.badBg : color.warnBg }}>
          <strong style={{ color: problems.some((p) => p.status === "bad") ? color.bad : color.warn, fontSize: "0.9rem" }}>
            {problems.length} reading{problems.length === 1 ? " needs" : "s need"} attention
          </strong>
          <span style={{ fontSize: "0.86rem", color: color.text }}>
            {problems.map(problemText).join(" · ")}
          </span>
        </div>
      ) : null}

      <div style={{ ...s.grid(180, space.sm) }}>
        {cpu ? <Tile label="CPU" value={pct(cpu.value)} meter={<Meter value={cpu.value} status="ok" label="CPU load" />} sub={cpu.detail} /> : null}
        {mem ? <Tile label="Memory" value={pct(mem.value)} meter={<Meter value={mem.value} status="ok" label="Memory used" />} sub={`${bytes(mem.used)} of ${bytes(mem.total)}`} /> : null}
        {swap ? <Tile label="Swap" value={pct(swap.value)} meter={<Meter value={swap.value} status="ok" label="Swap used" />} sub={`${bytes(swap.used)} of ${bytes(swap.total)}`} /> : null}
        {sysTemp ? <Tile label={`${sysTemp.label} temperature`} value={<span style={{ color: sysTemp.status === "ok" ? color.ink : toneColor(sysTemp.status) }}>{celsius(sysTemp.value)}</span>} sub={sysTemp.status === "ok" ? "Normal" : sysTemp.status === "warn" ? "Running warm" : sysTemp.status === "bad" ? "Too hot" : undefined} /> : null}
        {disks.length ? <Tile label="Disks" value={`${disks.filter((d) => d.status === "ok").length} / ${disks.length}`} sub="healthy" /> : null}
      </div>

      {usage.series.length || temps.series.length ? (
        <div style={{ ...s.grid(420, space.lg), alignItems: "start" }}>
          {usage.series.length ? (
            <Section title={`CPU and memory · last ${rangeLabel}`}>
              <TimeChart label={`CPU and memory use over the last ${rangeLabel}`} times={usage.times} series={usage.series} unit="pct" max={100} height={200} />
            </Section>
          ) : null}
          {temps.series.length ? (
            <Section title={`Temperatures · last ${rangeLabel}`}>
              <TimeChart label={`Temperatures over the last ${rangeLabel}`} times={temps.times} series={temps.series} unit="celsius" height={200} />
            </Section>
          ) : null}
        </div>
      ) : null}

      {disks.length ? (
        <Section title="Disks">
          <div style={{ overflowX: "auto", ...scrollArea, border: `1px solid ${color.border}`, borderRadius: radius.md }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={head}>Disk</th>
                  <th style={head}>Model</th>
                  <th style={{ ...head, textAlign: "right" }}>Size</th>
                  <th style={{ ...head, textAlign: "right" }}>Temperature</th>
                  <th style={head}>Health</th>
                </tr>
              </thead>
              <tbody>
                {disks.map((d) => {
                  const [model, serial] = d.detail.split(" · ");
                  return (
                    <tr key={d.id}>
                      <td style={{ ...cell, fontWeight: 650, color: color.ink, whiteSpace: "nowrap" }}>{d.label}</td>
                      <td style={cell}>
                        {model}
                        {serial ? <span style={{ display: "block", fontFamily: font.mono, fontSize: "0.76rem", color: color.muted }}>{serial}</span> : null}
                      </td>
                      <td style={{ ...cell, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{bytes(d.total)}</td>
                      <td style={{ ...cell, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", color: d.value !== null && d.value >= 50 ? color.warn : undefined }}>{celsius(d.value)}</td>
                      <td style={cell}>
                        <StateBadge m={d} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Section>
      ) : null}

      {storage.length ? (
        <Section title="Storage">
          <div style={{ ...s.grid(280, space.sm) }}>
            {storage.map((v) => (
              <div key={v.id} style={{ ...s.stack(8), padding: "12px 14px", border: `1px solid ${color.border}`, borderRadius: radius.md, minWidth: 0 }}>
                <div style={{ ...s.between(space.sm), flexWrap: "nowrap" }}>
                  <span style={{ minWidth: 0 }}>
                    <span style={{ display: "block", fontWeight: 650, color: color.ink, fontFamily: v.group === "filesystem" ? font.mono : undefined, fontSize: v.group === "filesystem" ? "0.86rem" : "0.95rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{v.label}</span>
                    <span style={{ ...s.small, fontSize: "0.78rem" }}>{v.group === "raid" ? `RAID group${v.detail ? ` · ${v.detail}` : ""}` : v.group === "volume" ? "Volume" : "File system"}</span>
                  </span>
                  {v.statusText || v.status !== "ok" ? <StateBadge m={v} /> : null}
                </div>
                {v.value !== null ? (
                  <>
                    <Meter value={v.value} status={v.status} label={`${v.label} used`} />
                    <span style={{ ...s.small, fontSize: "0.8rem", fontVariantNumeric: "tabular-nums" }}>
                      {pct(v.value)} used · {bytes(v.total !== null && v.used !== null ? v.total - v.used : null)} free of {bytes(v.total)}
                    </span>
                  </>
                ) : (
                  <span style={{ ...s.small, fontSize: "0.8rem" }}>{bytes(v.total)}</span>
                )}
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      {upsBy("source") || upsBy("charge") ? (
        <Section title="UPS">
          <div style={{ ...s.grid(170, space.sm) }}>
            {upsBy("source") ? <Tile label="Power" value={<span style={{ fontSize: "1.1rem", color: upsBy("source")!.status === "ok" ? color.ink : toneColor(upsBy("source")!.status) }}>{upsBy("source")!.statusText}</span>} /> : null}
            {upsBy("charge") ? <Tile label="Battery charge" value={pct(upsBy("charge")!.value)} meter={<Meter value={upsBy("charge")!.value} status={upsBy("charge")!.status} label="Battery charge" />} /> : null}
            {upsBy("runtime") ? <Tile label="Runtime left" value={<span style={{ color: upsBy("runtime")!.status === "ok" ? color.ink : toneColor(upsBy("runtime")!.status) }}>{minutes(upsBy("runtime")!.value)}</span>} sub="At the current load" /> : null}
            {upsBy("load") ? <Tile label="Load" value={pct(upsBy("load")!.value)} meter={<Meter value={upsBy("load")!.value} status={upsBy("load")!.status} label="UPS load" />} /> : null}
            {upsBy("battery") ? <Tile label="Battery" value={<StateBadge m={upsBy("battery")!} />} sub={upsBy("alarms")?.status !== "ok" ? upsBy("alarms")?.statusText : "No alarms"} /> : null}
          </div>
        </Section>
      ) : null}

      {printerState || supplies.length ? (
        <Section title="Printer">
          <div style={s.stack(space.sm)}>
            {printerState ? (
              <div style={{ ...s.row(space.sm), fontSize: "0.9rem" }}>
                <StateBadge m={printerState} />
                {printerState.detail ? <span style={{ fontFamily: font.mono, fontSize: "0.82rem", color: color.muted }}>{printerState.detail}</span> : null}
              </div>
            ) : null}
            {supplies.length ? (
              <div style={{ ...s.grid(220, space.sm) }}>
                {supplies.map((m) => {
                  const waste = m.detail === "waste";
                  return (
                    <div key={m.id} style={{ ...s.stack(6), padding: "10px 12px", border: `1px solid ${m.status === "ok" || m.status === "unknown" ? color.border : mix(toneColor(m.status), 40)}`, borderRadius: radius.md, minWidth: 0 }}>
                      <div style={{ ...s.between(space.sm), flexWrap: "nowrap" }}>
                        <span style={{ fontWeight: 650, color: color.ink, fontSize: "0.88rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={m.label}>
                          {m.label}
                        </span>
                        <span style={{ fontVariantNumeric: "tabular-nums", fontSize: "0.86rem", color: m.status === "ok" || m.status === "unknown" ? color.text : toneColor(m.status), whiteSpace: "nowrap" }}>
                          {m.value === null ? m.statusText : `${pct(m.value)} ${waste ? "full" : "left"}`}
                        </span>
                      </div>
                      {m.value !== null ? <Meter value={m.value} status={m.status} label={`${m.label} ${waste ? "full" : "left"}`} /> : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        </Section>
      ) : null}

      {fans.length ? (
        <Section title="Fans">
          <div style={{ ...s.row(space.sm) }}>
            {fans.map((f) => (
              <span key={f.id} style={{ ...s.row(8), padding: "6px 12px", borderRadius: radius.pill, border: `1px solid ${f.status === "ok" ? color.border : mix(color.warn, 40)}`, fontSize: "0.86rem" }}>
                <strong style={{ color: color.ink }}>{f.label}</strong>
                <span style={{ fontVariantNumeric: "tabular-nums", color: f.status === "ok" ? color.text : color.warn }}>{f.value === null ? "—" : f.value === 0 ? "Stopped" : `${Math.round(f.value)} rpm`}</span>
              </span>
            ))}
          </div>
        </Section>
      ) : null}
    </div>
  );
}
