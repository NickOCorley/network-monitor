import Link from "next/link";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { devices, events, internetOutages, internetTargets, jobs, subnets } from "@/db/schema";
import { Empty, Page, PageHead, Panel, Stat, StatusPill, TableWrap, mono, td, th } from "@/components/bits";
import { EventList } from "@/components/event-list";
import { KindTile } from "@/components/device-icon";
import { AutoRefresh } from "@/components/auto-refresh";
import { requireUser } from "@/lib/auth";
import { kindLabels, timeAgo } from "@/lib/format";
import { jobDefs, JOB_NAMES } from "@/lib/job-defs";
import { ipSortKey } from "@/lib/net";
import { displayName } from "@/poller/inventory";
import { diagnose, outageLength } from "@/poller/internet";
import { Badge } from "@/ui/components";
import { Button, RowLink, HoverRow } from "@/components/interactive";
import { Notice } from "@/ui/notice";
import { color, s, space } from "@/ui/theme";

export default async function Dashboard() {
  await requireUser();
  const now = Date.now();

  const [counts] = await db()
    .select({
      total: sql<number>`count(*) filter (where ${devices.hidden} is null)::int`,
      hidden: sql<number>`count(*) filter (where ${devices.hidden} is not null)::int`,
      monitored: sql<number>`count(*) filter (where ${devices.monitored})::int`,
      up: sql<number>`count(*) filter (where ${devices.monitored} and ${devices.status} = 'up')::int`,
      down: sql<number>`count(*) filter (where ${devices.monitored} and ${devices.status} = 'down')::int`,
      newToday: sql<number>`count(*) filter (where ${devices.hidden} is null and ${devices.firstSeenAt} > now() - interval '24 hours')::int`,
    })
    .from(devices)
    .where(isNull(devices.mergedIntoId));
  const kinds = await db()
    .select({ kind: devices.kind, n: sql<number>`count(*)::int` })
    .from(devices)
    .where(and(isNull(devices.mergedIntoId), isNull(devices.hidden)))
    .groupBy(devices.kind)
    .orderBy(desc(sql`count(*)`));
  const downList = await db()
    .select()
    .from(devices)
    .where(and(eq(devices.monitored, true), eq(devices.status, "down"), isNull(devices.mergedIntoId)))
    .orderBy(asc(devices.statusChangedAt));
  const recent = await db().select().from(events).orderBy(desc(events.at)).limit(12);
  const subnetRows = await db()
    .select({
      s: subnets,
      total: sql<number>`count(${devices.id})::int`,
      up: sql<number>`count(${devices.id}) filter (where ${devices.status} = 'up')::int`,
    })
    .from(subnets)
    .leftJoin(devices, and(eq(devices.subnetId, subnets.id), isNull(devices.hidden)))
    .groupBy(subnets.id);
  subnetRows.sort((a, b) => ipSortKey(a.s.cidr.split("/")[0]!) - ipSortKey(b.s.cidr.split("/")[0]!));
  const jobRows = new Map((await db().select().from(jobs)).map((j) => [j.name, j]));

  const netTargets = await db().select().from(internetTargets).where(eq(internetTargets.enabled, true));
  const netOpen = (await db().select().from(internetOutages).where(isNull(internetOutages.endedAt)).limit(1))[0];
  const netLast = Math.max(0, ...netTargets.map((t) => t.lastCheckedAt?.getTime() ?? 0));
  const net = netTargets.length && now - netLast < 3 * 60_000 ? diagnose(netTargets.map((t) => ({ name: t.name, role: t.role, kind: t.kind, ok: t.lastOk }))) : null;
  const netValue = !net ? "—" : net.state === "ok" || net.state === "partial" ? "Up" : net.state === "internet" ? "Down" : net.state === "local" ? "Local issue" : net.state === "dns" ? "DNS issue" : "—";
  const netTone = !net ? "info" : net.state === "ok" ? "ok" : net.state === "internet" ? "bad" : "warn";
  const netDetail = !netTargets.length ? "not set up" : !net ? "no recent results" : netOpen ? `for ${outageLength((now - netOpen.startedAt.getTime()) / 1000)}` : net.state === "partial" ? "some checks failing" : "ISP and DNS answering";

  const c = counts ?? { total: 0, hidden: 0, monitored: 0, up: 0, down: 0, newToday: 0 };
  const maxKind = Math.max(1, ...kinds.map((k) => k.n));
  const failing = JOB_NAMES.filter((n) => jobDefs[n].enabled() && jobRows.get(n)?.ok === false);

  return (
    <Page>
      <AutoRefresh seconds={30} />
      <PageHead title="Dashboard" intro="Live state of everything the monitor knows about. Refreshes every 30 seconds." />

      {c.total + c.hidden === 0 ? (
        <Panel>
          <Empty title="Nothing to monitor yet">
            Add the subnets you want swept on the{" "}
            <Link href="/subnets" style={s.link}>
              Subnets
            </Link>{" "}
            page, or connect Active Directory and UniFi under Settings. Devices appear here as they&apos;re found.
          </Empty>
        </Panel>
      ) : null}

      <div style={s.grid(150, space.md)}>
        <Stat label="Devices up" value={c.up} detail={`of ${c.monitored} monitored`} tone="ok" icon="up" href="/devices?status=up" />
        <Stat label="Devices down" value={c.down} detail={c.down ? "need attention" : "all clear"} tone={c.down ? "bad" : "ok"} icon="down" href="/devices?status=down" />
        <Stat label="Known devices" value={c.total} detail={`${c.total - c.monitored} not monitored${c.hidden ? ` · ${c.hidden} hidden` : ""}`} tone="accent" icon="devices" href="/devices" />
        <Stat label="Internet" value={netValue} detail={netDetail} tone={netTone} icon="globe" href="/internet" />
        <Stat label="New in 24 h" value={c.newToday} detail="found by scans and syncs" tone="info" icon="new" href="/events?type=new" />
      </div>

      {failing.length ? (
        <Notice
          tone="warn"
          title="A background job is failing"
          action={
            <Link href="/settings/jobs" style={s.link}>
              See details
            </Link>
          }
        >
          {failing.map((n) => jobDefs[n].label).join(", ")}
        </Notice>
      ) : null}

      <div style={{ ...s.grid(420, space.lg), alignItems: "start" }}>
        <div style={s.stack(space.lg)}>
        <Panel title={`Down (${downList.length})`} pad={false} actions={downList.length ? <Badge tone="bad">{downList.length} down</Badge> : c.monitored ? <Badge tone="ok">All up</Badge> : null}>
          {downList.length === 0 ? (
            <Empty title="Everything monitored is responding" />
          ) : (
            <TableWrap>
              <thead>
                <tr>
                  <th style={th}>Device</th>
                  <th style={th}>IP</th>
                  <th style={th}>Down since</th>
                </tr>
              </thead>
              <tbody>
                {downList.map((d) => (
                  <HoverRow key={d.id}>
                    <td style={td}>
                      <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <KindTile kind={d.kind} tone="bad" />
                        <span>
                          <RowLink href={`/devices/${d.id}`}>{displayName(d)}</RowLink>
                          <div style={s.small}>{kindLabels[d.kind]}</div>
                        </span>
                      </span>
                    </td>
                    <td style={{ ...td, ...mono }}>{d.ip}</td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{timeAgo(d.statusChangedAt, now)}</td>
                  </HoverRow>
                ))}
              </tbody>
            </TableWrap>
          )}
        </Panel>


        <Panel
          title="Subnets"
          pad={false}
          actions={
            <Link href="/subnets" style={{ ...s.small, color: color.link, fontWeight: 600 }}>
              Manage
            </Link>
          }
        >
          {subnetRows.length === 0 ? (
            <Empty title="No subnets yet">
              <Button href="/subnets" variant="secondary" style={{ marginTop: 8 }}>
                Add a subnet
              </Button>
            </Empty>
          ) : (
            <TableWrap>
              <thead>
                <tr>
                  <th style={th}>Network</th>
                  <th style={th}>Up / known</th>
                  <th style={th}>Last scan</th>
                </tr>
              </thead>
              <tbody>
                {subnetRows.map(({ s: sn, total, up }) => (
                  <HoverRow key={sn.id}>
                    <td style={td}>
                      <RowLink href={`/devices?subnet=${sn.id}`} style={{ ...mono }}>
                        {sn.cidr}
                      </RowLink>
                      {sn.name ? <div style={s.small}>{sn.name}</div> : null}
                    </td>
                    <td style={{ ...td, fontVariantNumeric: "tabular-nums" }}>
                      {up} / {total}
                    </td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{sn.scanEnabled ? timeAgo(sn.lastScanAt, now) : "Paused"}</td>
                  </HoverRow>
                ))}
              </tbody>
            </TableWrap>
          )}
        </Panel>

        <Panel title="By type" pad={false}>
          {kinds.length === 0 ? (
            <Empty title="No devices yet" />
          ) : (
            <TableWrap>
              <tbody>
                {kinds.map((k) => (
                  <HoverRow key={k.kind}>
                    <td style={td}>
                      <span style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <KindTile kind={k.kind} size={28} />
                        <RowLink href={`/devices?kind=${k.kind}`}>{kindLabels[k.kind] ?? k.kind}</RowLink>
                      </span>
                    </td>
                    <td style={{ ...td, width: "45%" }}>
                      <div aria-hidden="true" style={{ height: 8, borderRadius: 4, background: color.sunken, overflow: "hidden" }}>
                        <div style={{ height: "100%", width: `${Math.max(4, (k.n / maxKind) * 100)}%`, borderRadius: 4, background: color.accent }} />
                      </div>
                    </td>
                    <td style={{ ...td, textAlign: "right", fontVariantNumeric: "tabular-nums", width: 48, color: color.ink, fontWeight: 650 }}>{k.n}</td>
                  </HoverRow>
                ))}
              </tbody>
            </TableWrap>
          )}
        </Panel>
        </div>
        <Panel
          title="Recent events"
          pad={false}
          actions={
            <Link href="/events" style={{ ...s.small, color: color.link, fontWeight: 600 }}>
              All events
            </Link>
          }
        >
          <EventList events={recent} now={now} />
        </Panel>
      </div>
      <StatusLegend />
    </Page>
  );
}

function StatusLegend() {
  return (
    <p style={{ ...s.small, ...s.row(space.sm) }}>
      <StatusPill status="up" /> answered the last check
      <StatusPill status="down" /> missed the last checks
      <StatusPill status="unknown" /> not checked yet
    </p>
  );
}
