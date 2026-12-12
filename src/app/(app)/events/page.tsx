import type { Metadata } from "next";
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { events } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Page, PageHead, Panel } from "@/components/bits";
import { EventList } from "@/components/event-list";
import { HoverLink } from "@/components/interactive";
import { requireUser } from "@/lib/auth";
import { color, mix, radius, s, space } from "@/ui/theme";
import { scrollArea } from "@/components/scroll";

export const metadata: Metadata = { title: "Events" };

const TYPES = [
  { value: "down", label: "Went down" },
  { value: "up", label: "Back up" },
  { value: "new", label: "New devices" },
  { value: "changed", label: "Changes" },
  { value: "health", label: "Health" },
  { value: "interface", label: "Interfaces" },
  { value: "service", label: "Service checks" },
  { value: "certificate", label: "Certificates" },
  { value: "address", label: "IP conflicts" },
  { value: "log", label: "Syslog and traps" },
  { value: "access", label: "Access" },
  { value: "job", label: "Background jobs" },
] as const;

export default async function EventsPage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  await requireUser();
  const sp = await searchParams;
  const type = TYPES.find((t) => t.value === sp.type)?.value;
  const [rows, counts] = await Promise.all([
    db()
      .select()
      .from(events)
      .where(type ? eq(events.type, type) : undefined)
      .orderBy(desc(events.at))
      .limit(300),
    db()
      .select({ type: events.type, n: sql<number>`count(*)::int` })
      .from(events)
      .groupBy(events.type),
  ]);
  const count = new Map(counts.map((c) => [c.type, c.n]));
  const total = counts.reduce((a, c) => a + c.n, 0);

  const chips = [{ value: "", label: "All", n: total }, ...TYPES.map((t) => ({ ...t, n: count.get(t.value) ?? 0 }))];

  return (
    <Page>
      <AutoRefresh seconds={30} />
      <PageHead title="Events" intro="Outages, recoveries, new devices and changes, newest first." />
      <nav aria-label="Filter events" style={{ position: "relative", overflowX: "auto", ...scrollArea, margin: "0 -4px", padding: 4 }}>
        <div style={{ ...s.row(space.xs), flexWrap: "nowrap" }}>
          {chips.map((c) => {
            const on = (type ?? "") === c.value;
            return (
              <HoverLink
                key={c.value || "all"}
                href={c.value ? `/events?type=${c.value}` : "/events"}
                aria-current={on ? "page" : undefined}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 8,
                  minHeight: 38,
                  padding: "0 14px",
                  borderRadius: radius.pill,
                  border: `1px solid ${on ? mix(color.accentStrong, 40) : color.border}`,
                  background: on ? color.accentSoft : color.surface,
                  color: on ? color.accentStrong : color.text,
                  textDecoration: "none",
                  fontSize: "0.9rem",
                  fontWeight: on ? 700 : 600,
                  whiteSpace: "nowrap",
                }}
                hoverStyle={on ? undefined : { background: color.sunken, borderColor: color.borderStrong }}
              >
                {c.label}
                <span style={{ fontSize: "0.78rem", fontWeight: 650, color: on ? color.accentStrong : color.muted, fontVariantNumeric: "tabular-nums" }}>{c.n}</span>
              </HoverLink>
            );
          })}
        </div>
      </nav>
      <Panel pad={false}>
        <EventList events={rows} now={Date.now()} groupByDay />
      </Panel>
      {rows.length === 300 ? <p style={s.small}>Showing the latest 300.</p> : null}
    </Page>
  );
}
