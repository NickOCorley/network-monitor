/**
 * Keeps the outages table in step with device and service check status. Run after each round of
 * checks: it opens an outage for anything down without one, and closes open ones for anything that's
 * no longer down, paused, merged into another device, or disabled. Reconciling (rather than writing
 * on each transition) also covers status resets, restarts and pauses without extra bookkeeping.
 */
import { and, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { outages } from "@/db/schema";

/** Outages are kept this long, for yearly reports. */
export const OUTAGE_KEEP_DAYS = 400;

export async function syncDeviceOutages(): Promise<void> {
  await db().execute(sql`
    update outages o
    set ended_at = greatest(o.started_at, case when d.status = 'up' and d.monitored then coalesce(d.status_changed_at, now()) else now() end)
    from devices d
    where o.device_id = d.id and o.ended_at is null
      and (d.status <> 'down' or not d.monitored or d.merged_into_id is not null)
  `);
  await db().execute(sql`
    insert into outages (device_id, started_at)
    select d.id, coalesce(d.status_changed_at, now())
    from devices d
    where d.status = 'down' and d.monitored and d.merged_into_id is null
      and not exists (select 1 from outages o where o.device_id = d.id and o.ended_at is null)
  `);
}

export async function syncServiceOutages(): Promise<void> {
  await db().execute(sql`
    update outages o
    set ended_at = greatest(o.started_at, case when c.status = 'up' and c.enabled then coalesce(c.status_changed_at, now()) else now() end)
    from service_checks c
    where o.check_id = c.id and o.ended_at is null
      and (c.status <> 'down' or not c.enabled)
  `);
  await db().execute(sql`
    insert into outages (check_id, started_at)
    select c.id, coalesce(c.status_changed_at, now())
    from service_checks c
    where c.status = 'down' and c.enabled
      and not exists (select 1 from outages o where o.check_id = c.id and o.ended_at is null)
  `);
}

export async function pruneOutages(): Promise<void> {
  await db()
    .delete(outages)
    .where(and(isNotNull(outages.endedAt), lt(outages.endedAt, sql`now() - ${sql.raw(`interval '${OUTAGE_KEEP_DAYS} days'`)}`)));
}
