import type { Metadata } from "next";
import Link from "next/link";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { subnets } from "@/db/schema";
import { Empty, Page, PageHead, Panel, Stat, TableWrap, mono, td, th } from "@/components/bits";
import { Button } from "@/components/interactive";
import { TagList } from "@/components/tag-list";
import { requireUser } from "@/lib/auth";
import { allTags } from "@/lib/device-filters";
import { duration, kindLabels } from "@/lib/format";
import { DEVICE_KINDS } from "@/lib/kinds";
import { ipSortKey } from "@/lib/net";
import { deviceUptime, internetUptime, readReportParams, reportQuery, serviceUptime, trackingStart, type UptimeRow } from "@/lib/uptime";
import { formatAvailability, periodOptions, SLA_TARGETS, type DayUptime } from "@/lib/uptime-calc";
import { Notice } from "@/ui/notice";
import { Select } from "@/ui/select";
import { color, s, space } from "@/ui/theme";
import { PrintButton } from "./print-button";

export const metadata: Metadata = { title: "Uptime reports" };

/** Printing: no header or controls, light colors, tables that don't split a row across pages. */
const PRINT_CSS = `@media print {
  html { color-scheme: light !important; }
  body { background: #fff !important; }
  header, [data-noprint] { display: none !important; }
  tr { break-inside: avoid; }
  a { color: inherit !important; text-decoration: none !important; }
  * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}`;

const dateFmt = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

function DayStrip({ days, target }: { days: DayUptime[]; target: number }) {
  const bad = days.filter((d) => d.downSec > 0).length;
  return (
    <span role="img" aria-label={bad ? `${bad} day${bad === 1 ? "" : "s"} with downtime` : "No downtime on any day"} style={{ display: "inline-flex", gap: 2 }}>
      {days.map((d) => {
        const avail = d.coveredSec ? 1 - d.downSec / d.coveredSec : null;
        const bg = avail === null ? color.sunken : d.downSec === 0 ? color.ok : avail < target ? color.bad : color.warn;
        const label = `${d.day.toLocaleDateString("en-US", { month: "short", day: "numeric" })}: ${avail === null ? "not watched" : d.downSec ? `${duration(Math.max(60, d.downSec))} down (${formatAvailability(avail)})` : "no downtime"}`;
        return <span key={d.day.getTime()} title={label} style={{ width: 7, height: 18, borderRadius: 2, background: bg, opacity: avail === null ? 0.6 : d.downSec ? 1 : 0.55 }} />;
      })}
    </span>
  );
}

function UptimeTable({ rows, target, showDays, what }: { rows: UptimeRow[]; target: number; showDays: boolean; what: string }) {
  return (
    <TableWrap>
      <thead>
        <tr>
          <th style={th}>{what}</th>
          <th style={{ ...th, textAlign: "right" }}>Availability</th>
          <th style={{ ...th, textAlign: "right" }}>Downtime</th>
          <th style={{ ...th, textAlign: "right" }}>Outages</th>
          <th style={{ ...th, textAlign: "right" }}>Longest</th>
          {showDays ? <th style={th}>By day</th> : null}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const miss = r.availability !== null && r.availability < target;
          return (
            <tr key={r.id}>
              <td style={{ ...td, minWidth: 200 }}>
                <Link href={r.href} style={{ color: color.ink, fontWeight: 650, textDecoration: "none" }}>
                  {r.name}
                </Link>
                <div style={{ ...s.small, fontSize: "0.8rem" }}>
                  <span style={/^\d+\.\d+\.\d+\.\d+$/.test(r.detail) ? mono : undefined}>{r.detail}</span>
                  {r.type !== "Internet" ? ` · ${r.type}` : ""}
                </div>
                {r.tags.length ? (
                  <div style={{ marginTop: 3 }}>
                    <TagList tags={r.tags} />
                  </div>
                ) : null}
              </td>
              <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", fontWeight: miss ? 700 : 600, color: miss ? color.bad : r.availability === null ? color.muted : r.downSec ? color.ink : color.ok }}>
                {formatAvailability(r.availability)}
                {miss ? <div style={{ fontSize: "0.74rem", fontWeight: 600 }}>below target</div> : null}
              </td>
              <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{r.downSec ? duration(Math.max(60, r.downSec)) : "—"}</td>
              <td style={{ ...td, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                {r.outages || "—"}
                {r.ongoing ? <div style={{ fontSize: "0.74rem", color: color.bad, fontWeight: 650 }}>down now</div> : null}
              </td>
              <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{r.outages ? duration(Math.max(60, r.longestSec)) : "—"}</td>
              {showDays ? <td style={td}>{r.days ? <DayStrip days={r.days} target={target} /> : null}</td> : null}
            </tr>
          );
        })}
      </tbody>
    </TableWrap>
  );
}

export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireUser();
  const now = new Date();
  const params = readReportParams(await searchParams, now);
  const { period, search, target, filtered } = params;
  const since = await trackingStart();
  const [deviceRows, serviceRows, internetRows, tags, subnetList] = await Promise.all([
    deviceUptime(period, search, since, now),
    serviceUptime(period, search, filtered, since, now),
    filtered ? Promise.resolve(null) : internetUptime(period, since, now),
    allTags(),
    db().select({ id: subnets.id, cidr: subnets.cidr, name: subnets.name }).from(subnets).orderBy(asc(subnets.cidr)),
  ]);
  subnetList.sort((a, b) => ipSortKey(a.cidr.split("/")[0]!) - ipSortKey(b.cidr.split("/")[0]!));
  const showDays = Boolean(deviceRows[0]?.days ?? serviceRows[0]?.days);
  const counted = deviceRows.filter((r) => r.availability !== null);
  const meeting = counted.filter((r) => r.availability! >= target).length;
  const avg = counted.length ? counted.reduce((a, r) => a + r.availability!, 0) / counted.length : null;
  const outageCount = deviceRows.reduce((a, r) => a + r.outages, 0);
  const downSec = deviceRows.reduce((a, r) => a + r.downSec, 0);
  const end = period.to.getTime() >= now.getTime() - 60_000 ? now : new Date(period.to.getTime() - 1);

  return (
    <Page>
      <style>{PRINT_CSS}</style>
      <PageHead
        title="Uptime reports"
        intro={
          <>
            {period.label}: {dateFmt(period.from)} to {dateFmt(end)} · target {params.targetKey}%
            <span data-noprint>. Downtime runs from when something is marked down until it answers again.</span>
          </>
        }
        actions={
          <div data-noprint style={s.row(space.sm)}>
            <Button href={`/api/reports/uptime?${reportQuery(params)}`} variant="secondary">
              Download CSV
            </Button>
            <PrintButton />
          </div>
        }
      />

      <form method="get" data-noprint style={{ display: "flex", flexWrap: "wrap", gap: space.sm, alignItems: "center" }}>
        <div style={{ flex: "1 1 200px" }}>
          <Select name="period" label="Period" defaultValue={period.key} submitOnChange options={periodOptions(now)} />
        </div>
        <div style={{ flex: "1 1 140px" }}>
          <Select name="target" label="Target" defaultValue={params.targetKey} submitOnChange options={SLA_TARGETS.map((t) => ({ value: t, label: `Target ${t}%` }))} />
        </div>
        <div style={{ flex: "1 1 150px" }}>
          <Select name="kind" label="Type" defaultValue={search.kind ?? ""} placeholder="Any type" submitOnChange options={DEVICE_KINDS.map((k) => ({ value: k, label: kindLabels[k]! }))} />
        </div>
        {tags.length ? (
          <div style={{ flex: "1 1 150px" }}>
            <Select name="tag" label="Tag" defaultValue={search.tag ?? ""} placeholder="Any tag" submitOnChange options={tags.map((t) => ({ value: t.tag, label: `${t.tag} (${t.count})` }))} />
          </div>
        ) : null}
        <div style={{ flex: "1 1 150px" }}>
          <Select name="subnet" label="Subnet" defaultValue={search.subnet ?? ""} placeholder="Any subnet" submitOnChange options={subnetList.map((x) => ({ value: String(x.id), label: x.name ? `${x.cidr} · ${x.name}` : x.cidr }))} />
        </div>
        {filtered ? (
          <Button href={`/reports?period=${period.key}&target=${params.targetKey}`} variant="ghost" style={{ flex: "none" }}>
            Clear filters
          </Button>
        ) : null}
      </form>

      {since.getTime() > period.from.getTime() ? (
        <Notice tone="info">Outage records start {dateFmt(since)}, so time before that isn&apos;t counted either way. Each device also counts only from when it was first found.</Notice>
      ) : null}

      <div style={s.grid(180, space.md)}>
        <Stat label="Meeting the target" value={`${meeting} / ${counted.length}`} detail={`devices at ${params.targetKey}% or better`} tone={counted.length && meeting < counted.length ? "warn" : "ok"} />
        <Stat label="Average availability" value={formatAvailability(avg)} detail="across these devices" />
        <Stat label="Outages" value={outageCount} detail={outageCount ? `${duration(Math.max(60, downSec))} down in total` : "none in this period"} tone={outageCount ? "bad" : "ok"} />
      </div>

      <Panel title={`Devices (${deviceRows.length})`} pad={false}>
        {deviceRows.length ? <UptimeTable rows={deviceRows} target={target} showDays={showDays} what="Device" /> : <Empty title="No monitored devices match">Change the filters, or turn on monitoring for the devices on their pages.</Empty>}
      </Panel>

      {serviceRows.length ? (
        <Panel title={`Service checks (${serviceRows.length})`} pad={false}>
          <UptimeTable rows={serviceRows} target={target} showDays={showDays} what="Check" />
        </Panel>
      ) : null}

      {internetRows ? (
        <Panel title="Internet" pad={false}>
          <UptimeTable rows={internetRows} target={target} showDays={showDays} what="Connection" />
        </Panel>
      ) : null}

      <p style={{ ...s.small, margin: 0 }}>
        Generated {now.toLocaleString("en-US")}. Paused devices and checks aren&apos;t included. Availability is rounded down.
      </p>
    </Page>
  );
}
