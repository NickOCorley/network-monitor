"use client";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Panel } from "@/components/bits";
import { fullScreenStyle, useFullScreen } from "@/components/full-screen";
import { Button } from "@/components/interactive";
import { scrollArea } from "@/components/scroll";
import { DISPLAY_FILTER_EXAMPLES, SPAN_OPTIONS } from "@/lib/capture-options";
import type { DetailNode, WindowStats } from "@/lib/capture/parse";
import { RULE_COLORS, clock, fromBase64, fromLocalInput, packetClock, sameDay, span as spanText, toLocalInput } from "@/lib/capture/view";
import { bytes as fmtBytes } from "@/lib/format";
import { buttonStyle } from "@/ui/components";
import { Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { Select } from "@/ui/select";
import { color, font, mix, radius, s, space } from "@/ui/theme";
import { FollowView } from "./follow-view";
import { PacketView, chip } from "./packet-view";
import { StatsView } from "./stats-view";

export type Tab = "packets" | "stats" | "files";
type View = { end: number | null; span: number; filter: string };
type Query = View & { from: number; to: number; n: number };
type Row = { file: string; frame: number; time: string; src: string; dst: string; protocol: string; length: number; info: string; tcpStream: number | null; udpStream: number | null; color: string | null };
type Cursor = { file: string; frame: number };
type List = { loading: boolean; rows: Row[]; next: Cursor | null; error?: string; stoppedAt?: string; files?: number };
type Detail = { key: string; loading: boolean; tree?: DetailNode[]; bytes?: Uint8Array | null; error?: string };
type FileRow = { name: string; start: string; end: string; size: number };

const PAGE = 500;
const MAX_ROWS = 5000;
const keyOf = (r: { file: string; frame: number }) => `${r.file}:${r.frame}`;
const mk = (v: View, n: number, now: number): Query => {
  const to = v.end ?? Math.ceil(now / 1000) * 1000;
  return { ...v, from: to - v.span * 1000, to, n };
};
const qs = (q: Query, extra: Record<string, string> = {}) => new URLSearchParams({ from: String(q.from), to: String(q.to), filter: q.filter, ...extra }).toString();

async function getJson<T>(url: string, signal: AbortSignal): Promise<T & { error?: string }> {
  const r = await fetch(url, { signal });
  const j = await r.json().catch(() => ({ error: `The server answered ${r.status}.` }));
  return j as T & { error?: string };
}

export function Explorer({
  captureId,
  name,
  tz,
  now,
  initial,
  timeline,
}: {
  captureId: number;
  /** The capture's name, shown at the top in full screen. */
  name: string;
  tz: string;
  /** The server's clock when the page was made, so the first render matches. */
  now: number;
  initial: View & { tab: Tab };
  timeline: { start: number; end: number; bins: number[] } | null;
}) {
  const [q, setQ] = useState<Query>(() => mk(initial, 0, now));
  const [tab, setTab] = useState<Tab>(initial.tab);
  const [draft, setDraft] = useState(initial.filter);
  const [check, setCheck] = useState<{ text: string; error: string | null } | null>(null);
  const [list, setList] = useState<List>({ loading: true, rows: [], next: null });
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [follow, setFollow] = useState<{ file: string; proto: "tcp" | "udp"; stream: number } | null>(null);
  const [stats, setStats] = useState<{ n: number; loading: boolean; data?: WindowStats; error?: string } | null>(null);
  const [files, setFiles] = useState<{ n: number; rows?: FileRow[]; error?: string } | null>(null);
  const [colors, setColors] = useState(true);
  const detailAbort = useRef<AbortController | null>(null);
  const tableRef = useRef<HTMLDivElement>(null);
  const [full, setFull] = useFullScreen("nm-capture-full");

  const go = useCallback((patch: Partial<View>) => setQ((old) => mk({ end: old.end, span: old.span, filter: old.filter, ...patch }, old.n + 1, Date.now())), []);
  const applyFilter = useCallback(
    (f: string) => {
      setDraft(f);
      setTab("packets");
      go({ filter: f.trim() });
    },
    [go],
  );

  useEffect(() => {
    setColors(localStorage.getItem("nm-capture-colors") !== "off");
  }, []);

  // The address bar keeps the view, so a reload or a shared link opens the same packets.
  useEffect(() => {
    const p = new URLSearchParams();
    if (q.end !== null) p.set("end", String(q.end));
    if (q.span !== 300) p.set("span", String(q.span));
    if (q.filter) p.set("filter", q.filter);
    if (tab !== "packets") p.set("tab", tab);
    const url = `${location.pathname}${p.size ? `?${p}` : ""}`;
    if (url !== `${location.pathname}${location.search}`) history.replaceState(history.state, "", url);
  }, [q, tab]);

  // The packet list: first page whenever the window or filter changes.
  useEffect(() => {
    const ac = new AbortController();
    setList({ loading: true, rows: [], next: null });
    setSelected(null);
    setDetail(null);
    getJson<List>(`/api/captures/${captureId}?view=packets&limit=${PAGE}&${qs(q)}`, ac.signal)
      .then((j) => setList({ loading: false, rows: j.rows ?? [], next: j.next ?? null, error: j.error, stoppedAt: j.stoppedAt, files: j.files }))
      .catch((e) => {
        if (!ac.signal.aborted) setList({ loading: false, rows: [], next: null, error: String(e) });
      });
    return () => ac.abort();
  }, [q, captureId]);

  useEffect(() => {
    if (tab !== "stats" || stats?.n === q.n) return;
    const ac = new AbortController();
    setStats({ n: q.n, loading: true });
    getJson<WindowStats>(`/api/captures/${captureId}?view=stats&${qs(q)}`, ac.signal)
      .then((j) => setStats({ n: q.n, loading: false, data: j.error ? undefined : j, error: j.error }))
      .catch((e) => {
        if (!ac.signal.aborted) setStats({ n: q.n, loading: false, error: String(e) });
      });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch only when the query or tab changes
  }, [tab, q, captureId]);

  useEffect(() => {
    if (tab !== "files" || files?.n === q.n) return;
    const ac = new AbortController();
    getJson<{ files: FileRow[] }>(`/api/captures/${captureId}?view=files&${qs(q)}`, ac.signal)
      .then((j) => setFiles({ n: q.n, rows: j.files, error: j.error }))
      .catch((e) => {
        if (!ac.signal.aborted) setFiles({ n: q.n, error: String(e) });
      });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch only when the query or tab changes
  }, [tab, q, captureId]);

  // Green or red filter box while typing, as Wireshark's is.
  useEffect(() => {
    const text = draft.trim();
    if (!text) return;
    const ac = new AbortController();
    const t = setTimeout(() => {
      getJson<{ error: string | null }>(`/api/captures/${captureId}?view=check&filter=${encodeURIComponent(text)}`, ac.signal)
        .then((j) => setCheck({ text, error: j.error ?? null }))
        .catch(() => {});
    }, 350);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [draft, captureId]);

  const loadMore = () => {
    if (!list.next) return;
    const ac = new AbortController();
    setList((l) => ({ ...l, loading: true }));
    getJson<List>(`/api/captures/${captureId}?view=packets&limit=${PAGE}&${qs(q, { after: keyOf(list.next) })}`, ac.signal)
      .then((j) => setList((l) => ({ ...l, loading: false, rows: [...l.rows, ...(j.rows ?? [])], next: j.next ?? null, error: j.error, stoppedAt: j.stoppedAt })))
      .catch((e) => setList((l) => ({ ...l, loading: false, error: String(e) })));
  };

  const select = (r: Row) => {
    const key = keyOf(r);
    setSelected(key);
    detailAbort.current?.abort();
    const ac = new AbortController();
    detailAbort.current = ac;
    setDetail({ key, loading: true });
    getJson<{ tree: DetailNode[]; bytes: string | null }>(`/api/captures/${captureId}?view=packet&file=${encodeURIComponent(r.file)}&frame=${r.frame}`, ac.signal)
      .then((j) => setDetail({ key, loading: false, tree: j.tree ?? [], bytes: j.bytes ? fromBase64(j.bytes) : null, error: j.error }))
      .catch((e) => {
        if (!ac.signal.aborted) setDetail({ key, loading: false, error: String(e) });
      });
  };

  const onTableKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const i = list.rows.findIndex((r) => keyOf(r) === selected);
    const next = list.rows[Math.max(0, Math.min(list.rows.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))];
    if (!next) return;
    select(next);
    tableRef.current?.querySelector(`[data-key="${CSS.escape(keyOf(next))}"]`)?.scrollIntoView({ block: "nearest" });
  };

  const withDate = !sameDay(q.from, q.to - 1, tz);
  const latest = q.end === null;
  const sel = list.rows.find((r) => keyOf(r) === selected) ?? null;
  const selIndex = sel ? list.rows.indexOf(sel) + 1 : 0;
  const checked = check && check.text === draft.trim() ? check : null;
  const filterLook = !draft.trim() ? null : checked ? (checked.error ? { background: mix(color.bad, 14), borderColor: color.bad } : { background: mix(color.ok, 14), borderColor: color.ok }) : null;
  const exportHref = `/api/captures/${captureId}/export?${qs(q)}`;

  // Full screen: the controls stay at the top (scrolling themselves on a short screen), and the
  // packets, statistics or files fill the rest, scrolling inside.
  const fill = { flex: 1, minHeight: 0 } as const;
  const scrolls = { ...fill, overflow: "auto", ...scrollArea } as const;

  return (
    <div style={full ? fullScreenStyle : s.stack(space.md)}>
      {full ? (
        <div style={{ ...s.between(space.sm), flex: "none" }}>
          <strong style={{ color: color.ink, fontSize: "1.05rem", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{name}</strong>
          <Button variant="secondary" onClick={() => setFull(false)} aria-pressed>
            Exit full screen
          </Button>
        </div>
      ) : null}
      <Panel style={full ? { flex: "none", maxHeight: "40%", overflow: "auto", ...scrollArea } : undefined}>
        <div style={s.stack(space.md)}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: space.sm, alignItems: "center" }}>
            <div style={{ width: 150 }}>
              <Select label="Time span" options={SPAN_OPTIONS} value={String(q.span)} onChange={(v) => go({ span: Number(v) })} />
            </div>
            <Button variant="secondary" onClick={() => go({ end: q.to - q.span * 1000 })} aria-label="Earlier">
              ◀ Earlier
            </Button>
            <Button variant="secondary" disabled={latest} onClick={() => go({ end: q.to + q.span * 1000 >= Date.now() ? null : q.to + q.span * 1000 })} aria-label="Later">
              Later ▶
            </Button>
            <Button variant={latest ? "secondary" : "primary"} onClick={() => go({ end: null })}>
              {latest ? "Refresh" : "Latest"}
            </Button>
            <label style={{ ...s.row(6), color: color.muted, fontSize: "0.86rem" }}>
              Ending
              <Input
                type="datetime-local"
                aria-label="Window ends at"
                value={toLocalInput(q.to, tz)}
                onChange={(e) => {
                  const t = fromLocalInput(e.target.value, tz);
                  if (t !== null) go({ end: t >= Date.now() ? null : t });
                }}
                style={{ width: 210 }}
              />
            </label>
            <div style={{ flex: "1 1 0" }} />
            {full ? null : (
              <Button variant="secondary" onClick={() => setFull(true)} aria-pressed={false}>
                Full screen
              </Button>
            )}
            <a href={exportHref} download style={{ ...buttonStyle("primary"), textDecoration: "none" }} title="One .pcapng file with this window's packets (only those the filter matches, if there is one)">
              Download for Wireshark{q.filter ? " (filtered)" : ""}
            </a>
          </div>

          <form
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              applyFilter(draft);
            }}
            style={{ display: "flex", flexWrap: "wrap", gap: space.sm, alignItems: "center" }}
          >
            <div style={{ flex: "3 1 320px" }}>
              <Input
                aria-label="Display filter"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="Display filter, as in Wireshark: ip.addr == 10.0.0.1 && dns"
                spellCheck={false}
                autoComplete="off"
                style={{ fontFamily: font.mono, ...filterLook }}
              />
            </div>
            <Button type="submit" variant="secondary">
              Apply
            </Button>
            {q.filter || draft ? (
              <Button type="button" variant="ghost" onClick={() => applyFilter("")}>
                Clear
              </Button>
            ) : null}
            <div style={{ flex: "1 1 200px" }}>
              <Select label="Filter examples" placeholder="Examples…" value="" options={DISPLAY_FILTER_EXAMPLES.map((x) => ({ value: x.filter, label: x.label }))} onChange={(v) => v && applyFilter(v)} />
            </div>
          </form>
          {checked?.error ? <span style={{ color: color.bad, fontSize: "0.85rem", marginTop: -6 }}>{checked.error}</span> : null}

          {timeline ? <Timeline timeline={timeline} q={q} tz={tz} onPick={(end) => go({ end })} /> : null}

          <div style={{ ...s.between(space.sm), color: color.muted, fontSize: "0.86rem" }}>
            <span>
              {clock(q.from, tz, true)} to {clock(q.to, tz, withDate)} · {spanText(q.span)}
              {latest ? " · up to now" : ""}
            </span>
            <span>{q.filter ? <code style={{ fontFamily: font.mono }}>{q.filter}</code> : "No display filter"}</span>
          </div>
        </div>
      </Panel>

      <div role="tablist" style={{ ...s.row(6), flex: "none", flexWrap: "nowrap", borderBottom: `1px solid ${color.border}` }}>
        {(
          [
            ["packets", "Packets"],
            ["stats", "Statistics"],
            ["files", "Files"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            role="tab"
            aria-selected={tab === k}
            type="button"
            onClick={() => setTab(k)}
            style={{
              font: "inherit",
              fontWeight: 650,
              padding: "8px 14px",
              border: 0,
              borderBottom: `2px solid ${tab === k ? color.accent : "transparent"}`,
              marginBottom: -1,
              background: "none",
              color: tab === k ? color.ink : color.muted,
              cursor: "pointer",
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "packets" ? (
        <div style={full ? { ...fill, display: "flex", flexDirection: "column", gap: 10 } : { display: "contents" }}>
          {list.error ? <Notice tone="bad">{list.error}</Notice> : null}
          <Panel
            pad={false}
            style={full ? { flex: sel ? "1 1 50%" : 1, minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" } : undefined}
            bodyStyle={full ? { ...fill, display: "flex", flexDirection: "column" } : undefined}
            title={
              <span style={{ fontSize: "0.95rem" }}>
                {list.loading && !list.rows.length ? "Reading…" : `${list.rows.length.toLocaleString("en-US")}${list.next ? "+" : ""} packet${list.rows.length === 1 ? "" : "s"}`}
              </span>
            }
            actions={
              <button
                type="button"
                style={chip}
                onClick={() => {
                  localStorage.setItem("nm-capture-colors", colors ? "off" : "on");
                  setColors(!colors);
                }}
                title="Wireshark's coloring rules"
              >
                Colors {colors ? "on" : "off"}
              </button>
            }
          >
            <div ref={tableRef} tabIndex={0} onKeyDown={onTableKey} aria-label="Packets" style={{ ...(full ? { flex: 1, minHeight: 0 } : { maxHeight: "48vh", minHeight: 160 }), overflow: "auto", ...scrollArea, outline: "none" }}>
              <table style={{ width: "100%", minWidth: 980, borderCollapse: "collapse", tableLayout: "fixed", fontFamily: font.mono, fontSize: "0.8rem" }}>
                <colgroup>
                  <col style={{ width: 70 }} />
                  <col style={{ width: withDate ? 190 : 140 }} />
                  <col style={{ width: 170 }} />
                  <col style={{ width: 170 }} />
                  <col style={{ width: 90 }} />
                  <col style={{ width: 70 }} />
                  <col />
                </colgroup>
                <thead>
                  <tr>
                    {["No.", "Time", "Source", "Destination", "Protocol", "Length", "Info"].map((h, i) => (
                      <th key={h} style={{ position: "sticky", top: 0, zIndex: 1, background: color.subtle, borderBottom: `1px solid ${color.border}`, padding: "6px 8px", textAlign: i === 0 || i === 5 ? "right" : "left", fontFamily: "inherit", fontWeight: 650, color: color.ink }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {list.rows.map((r, i) => {
                    const key = keyOf(r);
                    const isSel = key === selected;
                    const rule = colors && r.color ? RULE_COLORS[r.color] : undefined;
                    const look = isSel ? { background: color.accent, color: color.onAccent } : rule ? { background: rule[0], color: rule[1] } : { color: color.text };
                    const c = { padding: "2px 8px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } as const;
                    return (
                      <tr key={key} data-key={key} onClick={() => select(r)} style={{ ...look, cursor: "default" }} title={r.color ? `Coloring rule: ${r.color}` : undefined}>
                        <td style={{ ...c, textAlign: "right" }}>{i + 1}</td>
                        <td style={c}>{packetClock(r.time, tz, withDate)}</td>
                        <td style={c}>{r.src}</td>
                        <td style={c}>{r.dst}</td>
                        <td style={c}>{r.protocol}</td>
                        <td style={{ ...c, textAlign: "right" }}>{r.length}</td>
                        <td style={c}>{r.info}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!list.loading && !list.rows.length && !list.error ? (
                <p style={{ margin: 0, padding: "24px 18px", color: color.muted, textAlign: "center" }}>
                  {q.filter ? "No packets in this window match the filter." : list.files === 0 ? "Nothing was recorded in this window." : "No packets in this window."}
                </p>
              ) : null}
            </div>
            {list.next || list.stoppedAt || list.loading ? (
              <div style={{ ...s.row(space.sm), padding: "10px 14px", borderTop: `1px solid ${color.border}`, color: color.muted, fontSize: "0.85rem" }}>
                {list.next && list.rows.length < MAX_ROWS ? (
                  <Button variant="secondary" pending={list.loading} onClick={loadMore} style={{ minHeight: 34, padding: "4px 12px" }}>
                    Next {PAGE}
                  </Button>
                ) : null}
                {list.loading ? <span>Reading the capture…</span> : null}
                {list.stoppedAt && !list.loading ? <span>Stopped reading after 45 seconds. Narrow the window or the filter, or carry on with the button.</span> : null}
                {list.rows.length >= MAX_ROWS ? <span>That&apos;s as many as show here: narrow the window or filter, or download it for Wireshark.</span> : null}
              </div>
            ) : null}
          </Panel>

          {sel ? (
            <Panel
              style={full ? { flex: "1 1 50%", minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" } : undefined}
              bodyStyle={full ? scrolls : undefined}
              title={<span style={{ fontSize: "0.95rem" }}>Packet {selIndex} · {packetClock(sel.time, tz, true)}</span>}
              actions={
                <div style={s.row(6)}>
                  {sel.tcpStream !== null ? (
                    <button type="button" style={chip} onClick={() => setFollow({ file: sel.file, proto: "tcp", stream: sel.tcpStream! })}>
                      Follow TCP stream
                    </button>
                  ) : null}
                  {sel.udpStream !== null ? (
                    <button type="button" style={chip} onClick={() => setFollow({ file: sel.file, proto: "udp", stream: sel.udpStream! })}>
                      Follow UDP stream
                    </button>
                  ) : null}
                </div>
              }
            >
              {!detail || detail.loading ? (
                <p style={{ margin: 0, color: color.muted }}>Decoding…</p>
              ) : detail.error && !detail.tree?.length ? (
                <Notice tone="bad">{detail.error}</Notice>
              ) : (
                <PacketView key={detail.key} tree={detail.tree ?? []} bytes={detail.bytes ?? null} onFilter={applyFilter} />
              )}
            </Panel>
          ) : list.rows.length ? (
            <p style={{ margin: 0, flex: "none", color: color.muted, fontSize: "0.86rem" }}>Pick a packet to see its details and bytes. The arrow keys move through the list.</p>
          ) : null}
        </div>
      ) : null}

      {tab === "stats" ? (
        <Panel style={full ? { ...fill, display: "flex", flexDirection: "column" } : undefined} bodyStyle={full ? { ...scrolls, padding: 18 } : undefined}>
          {!stats || stats.loading ? (
            <p style={{ margin: 0, color: color.muted }}>Counting the window&apos;s packets… (a long window takes a while)</p>
          ) : stats.error ? (
            <Notice tone="bad">{stats.error}</Notice>
          ) : stats.data ? (
            <StatsView stats={stats.data} onFilter={applyFilter} />
          ) : null}
        </Panel>
      ) : null}

      {tab === "files" ? (
        <Panel pad={false} style={full ? { ...fill, display: "flex", flexDirection: "column" } : undefined} bodyStyle={full ? scrolls : undefined} title={<span style={{ fontSize: "0.95rem" }}>Files in this window</span>}>
          <div style={{ padding: "10px 18px", color: color.muted, fontSize: "0.86rem", borderBottom: `1px solid ${color.border}` }}>
            The capture is saved as a new file every 5 minutes (sooner when one reaches 256 MB). Each downloads as it is, unfiltered.
          </div>
          {!files || files.n !== q.n ? (
            <p style={{ margin: 0, padding: 18, color: color.muted }}>Listing…</p>
          ) : files.error ? (
            <div style={{ padding: 18 }}>
              <Notice tone="bad">{files.error}</Notice>
            </div>
          ) : files.rows?.length ? (
            <div style={{ overflowX: "auto", ...scrollArea }}>
              <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 560 }}>
                <thead>
                  <tr>
                    {["Started", "Last packet", "Size", ""].map((h, i) => (
                      <th key={i} style={{ textAlign: i === 2 ? "right" : "left", padding: "8px 18px", borderBottom: `1px solid ${color.border}`, color: color.muted, fontSize: "0.8rem", fontWeight: 650 }}>
                        {h || <span style={s.srOnly}>Download</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...files.rows].reverse().map((f) => (
                    <tr key={f.name}>
                      <td style={fileCell}>{clock(new Date(f.start).getTime(), tz, true)}</td>
                      <td style={fileCell}>{clock(new Date(f.end).getTime(), tz, !sameDay(new Date(f.start).getTime(), new Date(f.end).getTime(), tz))}</td>
                      <td style={{ ...fileCell, textAlign: "right" }}>{fmtBytes(f.size)}</td>
                      <td style={{ ...fileCell, textAlign: "right" }}>
                        <a href={`/api/captures/${captureId}/files/${encodeURIComponent(f.name)}`} download style={{ color: color.link, fontWeight: 650 }}>
                          Download
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p style={{ margin: 0, padding: 18, color: color.muted }}>No files cover this window.</p>
          )}
        </Panel>
      ) : null}

      {follow ? <FollowView captureId={captureId} {...follow} tz={tz} onFilter={applyFilter} onClose={() => setFollow(null)} /> : null}
    </div>
  );
}

const fileCell = { padding: "8px 18px", borderBottom: `1px solid ${color.border}`, color: color.text, fontSize: "0.88rem", fontVariantNumeric: "tabular-nums" } as const;

/** How much was recorded over the whole kept range, with the window marked. Click to move the window there. */
function Timeline({ timeline, q, tz, onPick }: { timeline: { start: number; end: number; bins: number[] }; q: Query; tz: string; onPick: (end: number | null) => void }) {
  const { start, end, bins } = timeline;
  const range = Math.max(1, end - start);
  const max = Math.max(1, ...bins);
  const w = bins.length;
  const x = (t: number) => ((Math.min(end, Math.max(start, t)) - start) / range) * w;
  const wx = x(q.from);
  const ww = Math.max(0.6, x(q.to) - wx);
  return (
    <div style={s.stack(4)}>
      <svg
        viewBox={`0 0 ${w} 40`}
        preserveAspectRatio="none"
        role="img"
        aria-label="Recorded traffic over the kept range; click to move the window"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const t = start + ((e.clientX - r.left) / r.width) * range;
          const half = (q.span * 1000) / 2;
          const to = t + half;
          onPick(to >= end - 5_000 ? null : Math.max(start + q.span * 1000, Math.round(to / 1000) * 1000));
        }}
        style={{ width: "100%", height: 48, display: "block", cursor: "pointer", background: color.sunken, borderRadius: radius.sm }}
      >
        {bins.map((b, i) => (b > 0 ? <rect key={i} x={i + 0.1} width={0.8} y={40 - Math.max(1.5, (b / max) * 38)} height={Math.max(1.5, (b / max) * 38)} fill={mix(color.accent, 55)} /> : null))}
        <rect x={wx} width={ww} y={0} height={40} fill={mix(color.accent, 22)} stroke={color.accent} strokeWidth={0.4} vectorEffect="non-scaling-stroke" />
      </svg>
      <div style={{ ...s.between(space.sm), color: color.muted, fontSize: "0.78rem" }}>
        <span>{clock(start, tz, true)}</span>
        <span>Recorded traffic · click to look at that time</span>
        <span>{clock(end, tz, !sameDay(start, end, tz))}</span>
      </div>
    </div>
  );
}
