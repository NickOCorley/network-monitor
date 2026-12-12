/**
 * The notify job: for each enabled channel, reads the event log past where that channel got to,
 * keeps the events it wants and sends them as one message. A channel set to group events waits until
 * its oldest pending event is that old, so a burst (a switch and everything behind it going down)
 * becomes one email. A failed send keeps its place and is retried, backing off from 1 to 15 minutes,
 * with whatever piled up in the meantime.
 */
import { and, asc, eq, gt, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { devices, events, notificationChannels, type DeviceKind, type NotificationChannel } from "@/db/schema";
import { deliver, type NotifyEvent } from "@/lib/notify";
import { wants } from "@/lib/notify-options";

/** Events read per channel per run. A bigger backlog goes out over the next runs. */
const BATCH = 500;
/**
 * Only events at least this old are read. Event ids come from a sequence, and two inserts can commit
 * out of order; reading only settled rows means a later id is never seen before an earlier one.
 */
const SETTLE_SEC = 5;

const backoffMs = (failures: number) => Math.min(15, 2 ** Math.max(0, failures - 1)) * 60_000;

/** The newest event id: where a new or resumed channel starts, so it doesn't send the history. */
export async function latestEventId(): Promise<number> {
  const [row] = await db().select({ id: sql<number>`coalesce(max(${events.id}), 0)::int` }).from(events);
  return row?.id ?? 0;
}

async function runChannel(ch: NotificationChannel, now: number): Promise<"sent" | "waiting" | "failed" | "idle"> {
  if (ch.failures > 0 && ch.lastAttemptAt && now - ch.lastAttemptAt.getTime() < backoffMs(ch.failures)) return "waiting";

  // The device's type and tags, as they are now, feed the channel's device filters.
  const pending: (NotifyEvent & { kind: DeviceKind | null; tags: string[] | null })[] = await db()
    .select({ id: events.id, at: events.at, deviceId: events.deviceId, label: events.label, type: events.type, severity: events.severity, message: events.message, detail: events.detail, href: events.href, kind: devices.kind, tags: devices.tags })
    .from(events)
    .leftJoin(devices, eq(devices.id, events.deviceId))
    .where(and(gt(events.id, ch.lastEventId), lte(events.at, sql`now() - ${sql.raw(`interval '${SETTLE_SEC} seconds'`)}`)))
    .orderBy(asc(events.id))
    .limit(BATCH);
  if (!pending.length) return "idle";
  const lastId = pending.at(-1)!.id;
  const matching = pending.filter((e) => wants(ch, e));

  if (!matching.length) {
    await db().update(notificationChannels).set({ lastEventId: lastId }).where(eq(notificationChannels.id, ch.id));
    return "idle";
  }
  // Grouping: wait for more unless the oldest has waited long enough (or the batch is already full).
  if (pending.length < BATCH && now - matching[0]!.at.getTime() < ch.groupSec * 1000) return "waiting";

  try {
    await deliver(ch, matching);
    await db()
      .update(notificationChannels)
      .set({ lastEventId: lastId, lastSentAt: new Date(), lastAttemptAt: new Date(), lastOk: true, lastError: null, failures: 0 })
      .where(eq(notificationChannels.id, ch.id));
    return "sent";
  } catch (err) {
    const message = (err as Error).message?.slice(0, 500) || String(err);
    console.warn(`[notify] ${ch.name}: ${message}`);
    await db()
      .update(notificationChannels)
      .set({ lastAttemptAt: new Date(), lastOk: false, lastError: message, failures: sql`${notificationChannels.failures} + 1` })
      .where(eq(notificationChannels.id, ch.id));
    return "failed";
  }
}

export async function notifyAll(): Promise<string> {
  const channels = await db().select().from(notificationChannels).where(eq(notificationChannels.enabled, true)).orderBy(asc(notificationChannels.id));
  if (!channels.length) return "No notification channels set up.";
  const now = Date.now();
  const results = await Promise.all(channels.map((ch) => runChannel(ch, now)));
  const n = (r: string) => results.filter((x) => x === r).length;
  const parts = [n("sent") && `${n("sent")} sent`, n("waiting") && `${n("waiting")} waiting`, n("failed") && `${n("failed")} failed`].filter(Boolean);
  const summary = `${channels.length} channel${channels.length === 1 ? "" : "s"}${parts.length ? `: ${parts.join(", ")}` : ", nothing new"}.`;
  // Every channel failing (the mail server is down) shows on the Background jobs page as a failure.
  const failed = channels.filter((_, i) => results[i] === "failed");
  if (failed.length && failed.length === channels.length) throw new Error(`Every channel failed to send (${failed.map((c) => c.name).join(", ")}). See Settings → Notifications.`);
  return summary;
}
