import type { Metadata } from "next";
import { and, desc, eq, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { events } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Page, PageHead, Panel } from "@/components/bits";
import { EventList } from "@/components/event-list";
import { requireUser } from "@/lib/auth";
import { Button } from "@/components/interactive";
import { Select } from "@/ui/select";
import { s, space } from "@/ui/theme";

export const metadata: Metadata = { title: "Events" };

const TYPES = [
  { value: "down", label: "Went down" },
  { value: "up", label: "Came back up" },
  { value: "new", label: "New devices" },
  { value: "changed", label: "Changes" },
] as const;

export default async function EventsPage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  await requireUser();
  const sp = await searchParams;
  const where: SQL[] = [];
  const type = TYPES.find((t) => t.value === sp.type)?.value;
  if (type) where.push(eq(events.type, type));
  const rows = await db()
    .select()
    .from(events)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(events.at))
    .limit(300);

  return (
    <Page>
      <AutoRefresh seconds={30} />
      <PageHead title="Events" intro="Outages, recoveries, new devices and changes, newest first (last 300)." />
      <form method="get" noValidate style={{ ...s.row(space.sm), maxWidth: 460 }}>
        <div style={{ flex: "1 1 220px" }}>
          <Select name="type" label="Event type" defaultValue={type ?? ""} placeholder="All events" options={TYPES} submitOnChange />
        </div>
        <Button type="submit" variant="secondary">
          Filter
        </Button>
      </form>
      <Panel pad={false}>
        <EventList events={rows} now={Date.now()} />
      </Panel>
    </Page>
  );
}
