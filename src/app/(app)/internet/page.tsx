import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { asc, desc, gt, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { internetOutages, internetTargets, type InternetOutage, type InternetTarget } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Page, PageHead, Panel, Stat, TableWrap, mono, td, th } from "@/components/bits";
import { HoverRow } from "@/components/interactive";
import { TimeChart } from "@/components/time-chart";
import { requireUser } from "@/lib/auth";
import { ms, timeAgo } from "@/lib/format";
import { describeTarget, diagnose, outageLabels, outageLength, type VerdictState } from "@/poller/internet";
import { Badge, ShowAbove, ShowBelow } from "@/ui/components";
import { breakpoint, color, mix, radius, s, shadow, space } from "@/ui/theme";
import { AddRecommended, AddTargetForm, CheckNow, TargetActions } from "./internet-forms";

export const metadata: Metadata = { title: "Internet" };

const RANGES = {
  "24h": { hours: 24, bucket: "5 minutes", label: "24 hours" },
  "7d": { hours: 168, bucket: "1 hour", label: "7 days" },
  "30d": { hours: 720, bucket: "4 hours", label: "30 days" },
} as const;
type RangeKey = keyof typeof RANGES;

/** Results older than this mean the checks aren't running. */
const STALE_MS = 3 * 60_000;

const when = (d: Date) => d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

const stateTone: Record<VerdictState, { fg: string; badge: "ok" | "bad" | "warn" | "info" | "neutral" }> = {
  ok: { fg: color.ok, badge: "ok" },
  partial: { fg: color.warn, badge: "warn" },
  internet: { fg: color.bad, badge: "bad" },
  local: { fg: color.warn, badge: "warn" },
  dns: { fg: color.warn, badge: "warn" },
  unknown: { fg: color.muted, badge: "neutral" },
};

const outageTone: Record<InternetOutage["kind"], { fg: string; badge: "bad" | "warn" | "accent" }> = {
  internet: { fg: color.bad, badge: "bad" },
  local: { fg: color.warn, badge: "warn" },
  dns: { fg: color.info, badge: "accent" },
};

const ICONS = {
  monitor: "M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01",
  shield: "M12 2l8 3v6c0 5-3.5 9-8 11-4.5-2-8-6-8-11V5z",
  globe: "M2 12a10 10 0 1 0 20 0a10 10 0 1 0-20 0M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20",
  dns: "M4 6h16M4 12h16M4 18h10",
  ok: "M20 6 9 17l-5-5",
  bad: "M18 6 6 18M6 6l12 12",
  warn: "M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  unknown: "M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01",
} as const;

function Icon({ d, size = 20 }: { d: string; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d={d} />
    </svg>
  );
}

export default async function InternetPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  await requireUser();
  const sp = await searchParams;
  const rangeKey: RangeKey = sp.range === "7d" || sp.range === "30d" ? sp.range : "24h";
  const range = RANGES[rangeKey];
  const now = Date.now();
  const rangeStart = new Date(now - range.hours * 3600_000);

  const targets = await db().select().from(internetTargets).orderBy(asc(internetTargets.position), asc(internetTargets.id));
  const active = targets.filter((t) => t.enabled);
  const outages = await db()
    .select()
    .from(internetOutages)
    .where(or(isNull(internetOutages.endedAt), gt(internetOutages.endedAt, rangeStart)))
    .orderBy(desc(internetOutages.startedAt))
    .limit(200);
  const open = outages.find((o) => !o.endedAt) ?? null;
  const [first] = (await db().execute(sql`select min(at) as at from internet_samples`)) as unknown as { at: string | null }[];
  const firstSampleAt = first?.at ? new Date(first.at).getTime() : null;

  // Ping response time per target, bucketed.
  const pings = active.filter((t) => t.kind === "ping").slice(0, 6);
  const buckets = pings.length
    ? ((await db().execute(sql`
        select target_id as id,
               extract(epoch from date_bin(${range.bucket}::interval, at, timestamptz '2000-01-01'))::bigint * 1000 as t,
               avg(latency_ms)::real as avg,
               count(*) filter (where not ok)::int as failed
        from internet_samples
        where at > ${rangeStart.toISOString()}::timestamptz and target_id in (${sql.join(
          pings.map((p) => sql`${p.id}`),
          sql`, `,
        )})
        group by 1, 2 order by 2`)) as unknown as { id: number; t: string; avg: number | null; failed: number }[])
    : [];
  const times = [...new Set(buckets.map((b) => Number(b.t)))].sort((a, b) => a - b);
  const index = new Map(times.map((t, i) => [t, i]));
  const series = pings.map((p) => ({ name: p.name, values: times.map(() => null as number | null) }));
  const failures = times.map(() => 0);
  for (const b of buckets) {
    const i = index.get(Number(b.t))!;
    const si = pings.findIndex((p) => p.id === Number(b.id));
    if (si >= 0) series[si]!.values[i] = b.avg === null ? null : Number(b.avg);
    failures[i]! += b.failed;
  }

  // Verdict from the latest results (if they're recent).
  const lastChecked = Math.max(0, ...active.map((t) => t.lastCheckedAt?.getTime() ?? 0));
  const stale = active.length > 0 && now - lastChecked > STALE_MS;
  const verdict = stale
    ? { state: "unknown" as const, title: "No recent results", detail: lastChecked ? `The checks last ran ${timeAgo(new Date(lastChecked), now)}. Check that the monitor is running (Settings → Background jobs).` : "The first checks run within 30 seconds." }
    : diagnose(active.map((t) => ({ name: t.name, role: t.role, kind: t.kind, ok: t.lastOk })));
  const tone = stateTone[verdict.state];
  const publicIp = active.find((t) => t.kind === "http" && t.detail);

  // Uptime over the range: ISP and DNS outages count as down time. Local problems are listed apart,
  // since then the monitor can't tell whether the internet works.
  const covered = Math.max(0, now - Math.max(rangeStart.getTime(), firstSampleAt ?? now));
  const overlap = (o: InternetOutage) => Math.max(0, (o.endedAt?.getTime() ?? now) - Math.max(o.startedAt.getTime(), rangeStart.getTime()));
  const downMs = outages.filter((o) => o.kind !== "local").reduce((a, o) => a + overlap(o), 0);
  const uptime = covered > 0 ? Math.max(0, (1 - downMs / covered) * 100) : null;
  const isp = outages.filter((o) => o.kind === "internet");
  const local = outages.filter((o) => o.kind === "local");
  const longest = (list: InternetOutage[]) => outageLength(Math.max(...list.map((o) => ((o.endedAt?.getTime() ?? now) - o.startedAt.getTime()) / 1000)));
  const internetPings = active.filter((t) => t.role === "internet" && t.kind === "ping" && t.lastOk && t.lastLatencyMs !== null).map((t) => t.lastLatencyMs!);
  const avgPing = internetPings.length ? internetPings.reduce((a, b) => a + b, 0) / internetPings.length : null;
  const rangeLink = (k: RangeKey) => `/internet?range=${k}`;

  return (
    <Page>
      <AutoRefresh seconds={30} />
      <PageHead
        title="Internet"
        intro="Checks every 30 seconds whether the internet is reachable, and when it isn't, whether the ISP or your own network is to blame."
        actions={active.length ? <CheckNow /> : null}
      />

      {targets.length === 0 ? (
        <Panel>
          <Empty title="No internet checks yet">
            <div style={s.stack(space.md)}>
              <span>The recommended set pings your firewall, Cloudflare (1.1.1.1), Google (8.8.8.8) and Quad9 (9.9.9.9), looks up a name in DNS, and makes an HTTPS request that also shows your public IP address.</span>
              <span>
                <AddRecommended />
              </span>
            </div>
          </Empty>
        </Panel>
      ) : (
        <>
          {/* What's wrong, in one sentence. */}
          <section
            aria-label="Internet status"
            style={{
              display: "flex",
              flexWrap: "wrap",
              gap: space.md,
              alignItems: "flex-start",
              padding: "20px 22px",
              borderRadius: radius.lg,
              background: `linear-gradient(135deg, ${mix(tone.fg, 12)}, ${color.surface} 60%)`,
              border: `1px solid ${mix(tone.fg, 40)}`,
              boxShadow: shadow.card,
            }}
          >
            <span style={{ display: "grid", placeItems: "center", width: 52, height: 52, flex: "none", borderRadius: radius.md, background: mix(tone.fg, 18), color: tone.fg }}>
              <Icon d={verdict.state === "ok" ? ICONS.globe : verdict.state === "unknown" ? ICONS.unknown : verdict.state === "internet" ? ICONS.bad : ICONS.warn} size={26} />
            </span>
            <div style={{ ...s.stack(6), flex: "1 1 280px", minWidth: 0 }}>
              <h2 style={{ margin: 0, fontSize: "1.45rem", fontWeight: 750, letterSpacing: "-0.01em", color: color.ink }}>{verdict.title}</h2>
              <p style={{ margin: 0, color: color.text, maxWidth: 760 }}>{verdict.detail}</p>
              <div style={{ ...s.row(space.md), ...s.small, marginTop: 2 }}>
                {open ? (
                  <span>
                    <strong style={{ color: color.ink }}>{outageLabels[open.kind]}</strong> since {when(open.startedAt)} ({outageLength((now - open.startedAt.getTime()) / 1000)})
                  </span>
                ) : null}
                {lastChecked ? <span>Checked {timeAgo(new Date(lastChecked), now)}</span> : null}
                {publicIp ? (
                  <span>
                    Public IP <span style={{ ...mono, color: color.ink }}>{publicIp.detail}</span>
                    {publicIp.detailChangedAt ? ` since ${when(publicIp.detailChangedAt)}` : null}
                  </span>
                ) : null}
              </div>
            </div>
          </section>

          <PathPanel targets={active} stale={stale} />

          <div style={s.grid(170, space.md)}>
            <Stat label={`Uptime · ${range.label}`} value={uptime === null ? "—" : `${uptime >= 99.995 ? "100" : uptime.toFixed(2)}%`} detail={firstSampleAt && firstSampleAt > rangeStart.getTime() ? `since monitoring began ${timeAgo(new Date(firstSampleAt), now)}` : "ISP and DNS outages count as down"} tone={uptime !== null && uptime < 99.9 ? "bad" : "ok"} icon="globe" />
            <Stat label={`ISP outages · ${range.label}`} value={isp.length} detail={isp.length ? `longest ${longest(isp)}` : "none"} tone={isp.length ? "bad" : "ok"} icon="down" />
            <Stat label={`Local problems · ${range.label}`} value={local.length} detail={local.length ? `longest ${longest(local)}` : "none"} tone={local.length ? "warn" : "ok"} icon="devices" />
            <Stat label="Internet ping" value={avgPing === null ? "—" : ms(avgPing)} detail="average of the latest pings" tone="info" icon="up" />
          </div>

          <Panel title={`Outages · last ${range.label}`} actions={<RangeTabs current={rangeKey} href={rangeLink} />}>
            <div style={s.stack(space.md)}>
              <OutageStrip outages={outages} start={rangeStart.getTime()} end={now} dataFrom={firstSampleAt} />
              {outages.length === 0 ? (
                <p style={{ ...s.small, margin: 0 }}>No outages in the last {range.label}.</p>
              ) : (
                <TableWrap>
                  <thead>
                    <tr>
                      <th style={th}>What</th>
                      <th style={th}>Started</th>
                      <th style={th}>Length</th>
                      <th style={th}>What the checks saw</th>
                    </tr>
                  </thead>
                  <tbody>
                    {outages.map((o) => (
                      <HoverRow key={o.id}>
                        <td style={{ ...td, whiteSpace: "nowrap" }}>
                          <Badge tone={outageTone[o.kind].badge}>{outageLabels[o.kind]}</Badge>
                        </td>
                        <td style={{ ...td, whiteSpace: "nowrap" }}>{when(o.startedAt)}</td>
                        <td style={{ ...td, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                          {o.endedAt ? outageLength((o.endedAt.getTime() - o.startedAt.getTime()) / 1000) : <Badge tone="bad">Ongoing · {outageLength((now - o.startedAt.getTime()) / 1000)}</Badge>}
                        </td>
                        <td style={{ ...td, minWidth: 260, ...s.small, color: color.text }}>{o.detail}</td>
                      </HoverRow>
                    ))}
                  </tbody>
                </TableWrap>
              )}
            </div>
          </Panel>

          {pings.length ? (
            <Panel title={`Ping response time · last ${range.label}`} actions={<RangeTabs current={rangeKey} href={rangeLink} />}>
              {times.length ? (
                <TimeChart label={`Average ping response time for each check over the last ${range.label}`} times={times} series={series} failures={failures} unit="ms" />
              ) : (
                <Empty title="No results yet">The first checks run within 30 seconds.</Empty>
              )}
            </Panel>
          ) : null}

          <Panel title={`Checks (${targets.length})`} pad={false} actions={<AddRecommended label="Add recommended" />}>
            <TableWrap>
              <thead>
                <tr>
                  <th style={th}>Name</th>
                  <th style={th}>Check</th>
                  <th style={th}>Last result</th>
                  <th style={th}>Response</th>
                  <th style={th}>
                    <span style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {targets.map((t) => (
                  <HoverRow key={t.id}>
                    <td style={{ ...td, fontWeight: 650, color: color.ink }}>
                      {t.name}
                      <div style={{ ...s.small, fontWeight: 400, fontSize: "0.8rem" }}>{t.role === "local" ? "Local network" : "Internet"}</div>
                      {!t.enabled ? (
                        <Badge tone="neutral" style={{ marginTop: 4 }}>
                          Paused
                        </Badge>
                      ) : null}
                    </td>
                    <td style={{ ...td, ...s.small, color: color.text, overflowWrap: "anywhere", minWidth: 160 }}>{describeTarget(t)}</td>
                    <td style={td}>
                      {!t.enabled || t.lastOk === null ? (
                        <span style={s.small}>—</span>
                      ) : t.lastOk ? (
                        <Badge tone="ok">Answered</Badge>
                      ) : (
                        <span style={s.stack(2)}>
                          <Badge tone="bad" style={{ width: "fit-content" }}>
                            Failed
                          </Badge>
                          <span style={s.small}>{t.lastError}</span>
                        </span>
                      )}
                      {t.enabled && t.lastCheckedAt ? <div style={{ ...s.small, fontSize: "0.78rem" }}>{timeAgo(t.lastCheckedAt, now)}</div> : null}
                    </td>
                    <td style={{ ...td, ...mono }}>{t.enabled && t.lastOk ? ms(t.lastLatencyMs) : "—"}</td>
                    <td style={td}>
                      <TargetActions id={t.id} name={t.name} enabled={t.enabled} />
                    </td>
                  </HoverRow>
                ))}
              </tbody>
            </TableWrap>
          </Panel>
        </>
      )}

      <Panel title="Add a check">
        <AddTargetForm />
      </Panel>
    </Page>
  );
}

/* ------------------------------ Path view ------------------------------ */

type NodeState = "ok" | "bad" | "warn" | "unknown";
type PathNode = { key: string; title: string; sub: ReactNode; state: NodeState; icon: string };

const nodeColor: Record<NodeState, string> = { ok: color.ok, bad: color.bad, warn: color.warn, unknown: color.muted };
const nodeWord: Record<NodeState, string> = { ok: "working", bad: "not answering", warn: "partly answering", unknown: "not checked" };

function groupState(list: InternetTarget[], stale: boolean): NodeState {
  const known = list.filter((t) => t.lastOk !== null);
  if (stale || !known.length) return "unknown";
  const up = known.filter((t) => t.lastOk).length;
  return up === known.length ? "ok" : up === 0 ? "bad" : "warn";
}

function groupSub(list: InternetTarget[], empty: ReactNode): ReactNode {
  if (!list.length) return empty;
  const up = list.filter((t) => t.lastOk);
  const lat = up.filter((t) => t.kind !== "http").map((t) => t.lastLatencyMs).filter((v): v is number => v !== null);
  const avg = lat.length ? ms(lat.reduce((a, b) => a + b, 0) / lat.length) : null;
  if (list.length === 1) return `${describeTarget(list[0]!)}${up.length && avg ? ` · ${avg}` : ""}`;
  return `${up.length} of ${list.length} answering${avg ? ` · ${avg} avg` : ""}`;
}

function PathPanel({ targets, stale }: { targets: InternetTarget[]; stale: boolean }) {
  const local = targets.filter((t) => t.role === "local");
  const reach = targets.filter((t) => t.role === "internet" && t.kind !== "dns");
  const dns = targets.filter((t) => t.role === "internet" && t.kind === "dns");
  const nodes: PathNode[] = [
    { key: "monitor", title: "This monitor", sub: "Runs the checks", state: "ok", icon: ICONS.monitor },
    {
      key: "local",
      title: local.length === 1 ? local[0]!.name : "Local network",
      sub: groupSub(
        local,
        <>
          No local check. Add your firewall as a <em>Local network</em> check below.
        </>,
      ),
      state: groupState(local, stale),
      icon: ICONS.shield,
    },
    { key: "internet", title: "Internet", sub: groupSub(reach, "No internet checks"), state: groupState(reach, stale), icon: ICONS.globe },
    { key: "dns", title: "DNS", sub: groupSub(dns, "No DNS check"), state: groupState(dns, stale), icon: ICONS.dns },
  ];
  const summary = nodes.map((n) => `${n.title}: ${nodeWord[n.state]}`).join("; ");

  return (
    <Panel title="Path">
      <div role="img" aria-label={summary}>
        <ShowAbove px={breakpoint.nav}>
          <div aria-hidden="true" style={{ display: "flex", alignItems: "stretch", padding: 2 }}>
            {nodes.map((n, i) => (
              <div key={n.key} style={{ display: "contents" }}>
                {i > 0 ? <Link_ state={n.state} direction="row" /> : null}
                <NodeCard n={n} />
              </div>
            ))}
          </div>
        </ShowAbove>
        <ShowBelow px={breakpoint.nav}>
          <div aria-hidden="true" style={{ display: "flex", flexDirection: "column", padding: 2 }}>
            {nodes.map((n, i) => (
              <div key={n.key} style={{ display: "contents" }}>
                {i > 0 ? <Link_ state={n.state} direction="column" /> : null}
                <NodeCard n={n} />
              </div>
            ))}
          </div>
        </ShowBelow>
      </div>
    </Panel>
  );
}

function NodeCard({ n }: { n: PathNode }) {
  const c = nodeColor[n.state];
  return (
    <div
      style={{
        flex: "1 1 0",
        minWidth: 0,
        display: "flex",
        gap: 12,
        alignItems: "flex-start",
        padding: "14px 14px",
        borderRadius: radius.md,
        border: `1px solid ${n.state === "ok" || n.state === "unknown" ? color.border : mix(c, 55)}`,
        background: n.state === "ok" || n.state === "unknown" ? color.surface : mix(c, 8),
      }}
    >
      <span style={{ position: "relative", display: "grid", placeItems: "center", width: 40, height: 40, flex: "none", borderRadius: radius.md, background: mix(c, 14), color: c }}>
        <Icon d={n.icon} />
        <span style={{ position: "absolute", right: -5, bottom: -5, display: "grid", placeItems: "center", width: 18, height: 18, borderRadius: "50%", background: c, color: color.surface, border: `2px solid ${color.surface}` }}>
          <Icon d={n.state === "ok" ? ICONS.ok : n.state === "bad" ? ICONS.bad : n.state === "warn" ? "M12 7v6M12 17h.01" : "M8 12h8"} size={11} />
        </span>
      </span>
      <span style={{ ...s.stack(2), minWidth: 0 }}>
        <strong style={{ color: color.ink, overflowWrap: "anywhere" }}>{n.title}</strong>
        <span style={{ fontSize: "0.8rem", fontWeight: 650, color: n.state === "unknown" ? color.muted : c }}>{nodeWord[n.state][0]!.toUpperCase() + nodeWord[n.state].slice(1)}</span>
        <span style={{ ...s.small, fontSize: "0.8rem", overflowWrap: "anywhere" }}>{n.sub}</span>
      </span>
    </div>
  );
}

/** The link into a node: solid when it answers, dashed with a break when it doesn't. */
function Link_({ state, direction }: { state: NodeState; direction: "row" | "column" }) {
  const c = state === "unknown" ? color.borderStrong : nodeColor[state];
  const broken = state === "bad";
  const row = direction === "row";
  return (
    <div style={{ flex: row ? "0 0 36px" : "0 0 22px", display: "grid", placeItems: "center", position: "relative" }}>
      <span
        style={{
          ...(row ? { width: "100%", height: 0, borderTop: `2px ${broken || state === "unknown" ? "dashed" : "solid"} ${c}` } : { height: "100%", width: 0, borderLeft: `2px ${broken || state === "unknown" ? "dashed" : "solid"} ${c}` }),
        }}
      />
      {broken ? (
        <span style={{ position: "absolute", display: "grid", placeItems: "center", width: 18, height: 18, borderRadius: "50%", background: color.surface, color: c }}>
          <Icon d={ICONS.bad} size={14} />
        </span>
      ) : null}
    </div>
  );
}

/* ---------------------------- Outage strip ----------------------------- */

function OutageStrip({ outages, start, end, dataFrom }: { outages: InternetOutage[]; start: number; end: number; dataFrom: number | null }) {
  const span = end - start;
  const pct = (t: number) => `${(Math.min(Math.max(t, start), end) - start) / span * 100}%`;
  const noData = dataFrom === null ? end : Math.max(start, dataFrom);
  const kinds = [...new Set(outages.map((o) => o.kind))];
  const fmt = (t: number) => new Date(t).toLocaleString("en-US", span > 2 * 86400_000 ? { month: "short", day: "numeric" } : { hour: "numeric", minute: "2-digit" });
  return (
    <div style={s.stack(6)}>
      <div
        role="img"
        aria-label={outages.length ? `${outages.length} outage${outages.length === 1 ? "" : "s"} in this period, listed in the table below` : "No outages in this period"}
        style={{ position: "relative", height: 28, borderRadius: radius.sm, background: mix(color.ok, 22), overflow: "hidden" }}
      >
        {noData > start ? (
          <span
            style={{
              position: "absolute",
              left: 0,
              width: pct(noData),
              top: 0,
              bottom: 0,
              background: `repeating-linear-gradient(135deg, ${color.sunken} 0 6px, ${mix(color.borderStrong, 35)} 6px 8px)`,
            }}
          />
        ) : null}
        {outages.map((o) => {
          const a = Math.max(o.startedAt.getTime(), start);
          const b = o.endedAt?.getTime() ?? end;
          return (
            <span
              key={o.id}
              title={`${outageLabels[o.kind]} · ${when(o.startedAt)} · ${outageLength((b - o.startedAt.getTime()) / 1000)}`}
              style={{ position: "absolute", left: pct(a), width: `max(3px, calc(${pct(b)} - ${pct(a)}))`, top: 0, bottom: 0, background: outageTone[o.kind].fg }}
            />
          );
        })}
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", ...s.small, fontSize: "0.78rem" }}>
        <span>{fmt(start)}</span>
        <span>Now</span>
      </div>
      <div style={{ ...s.row(space.md), ...s.small, fontSize: "0.8rem" }}>
        <LegendSwatch c={mix(color.ok, 40)} label="Online" />
        {kinds.map((k) => (
          <LegendSwatch key={k} c={outageTone[k].fg} label={outageLabels[k]} />
        ))}
        {noData > start ? <LegendSwatch c={`repeating-linear-gradient(135deg, ${color.sunken} 0 3px, ${color.borderStrong} 3px 4px)`} label="Not monitored yet" /> : null}
      </div>
    </div>
  );
}

function LegendSwatch({ c, label }: { c: string; label: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <span aria-hidden="true" style={{ width: 12, height: 12, borderRadius: 3, background: c }} />
      {label}
    </span>
  );
}

function RangeTabs({ current, href }: { current: RangeKey; href: (k: RangeKey) => string }) {
  return (
    <span style={{ display: "inline-flex", border: `1px solid ${color.border}`, borderRadius: 999, padding: 2 }}>
      {(Object.keys(RANGES) as RangeKey[]).map((k) => (
        <Link
          key={k}
          href={href(k)}
          scroll={false}
          aria-current={k === current ? "true" : undefined}
          style={{
            display: "inline-flex",
            alignItems: "center",
            minHeight: 32,
            padding: "0 14px",
            borderRadius: 999,
            fontSize: "0.82rem",
            fontWeight: 650,
            textDecoration: "none",
            color: k === current ? color.accentStrong : color.muted,
            background: k === current ? color.accentSoft : "transparent",
          }}
        >
          {k}
        </Link>
      ))}
    </span>
  );
}
