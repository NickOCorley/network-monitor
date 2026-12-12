/**
 * Uptime arithmetic for reports: periods, and availability from a list of outages. Pure (no
 * database), so it can be tested on its own and used by the page and the CSV export alike.
 */

export type Period = { key: string; label: string; from: Date; to: Date };
export type Interval = { startedAt: Date; endedAt: Date | null };
export type DayUptime = { day: Date; coveredSec: number; downSec: number };
export type Uptime = {
  /** Seconds of the period this subject was watched: from when it (or outage tracking) started. */
  coveredSec: number;
  downSec: number;
  /** Outages that overlap the period. */
  outages: number;
  /** The longest of them, in full (also the parts outside the period). */
  longestSec: number;
  /** Down at the end of the period. */
  ongoing: boolean;
  /** 0–1; null when nothing of the period was covered. */
  availability: number | null;
  /** Per day, for periods of a month or less. */
  days: DayUptime[] | null;
};

const DAY_MS = 86_400_000;
const monthLabel = (d: Date) => d.toLocaleDateString("en-US", { month: "long", year: "numeric" });

/** The report periods: rolling windows, this month, each of the last 12 months, the last year. */
export function periodOptions(now = new Date()): { value: string; label: string }[] {
  const list = [
    { value: "7d", label: "Last 7 days" },
    { value: "30d", label: "Last 30 days" },
    { value: "90d", label: "Last 90 days" },
    { value: "month", label: `${monthLabel(now)} so far` },
  ];
  for (let i = 1; i <= 12; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    list.push({ value: `m:${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`, label: monthLabel(d) });
  }
  list.push({ value: "365d", label: "Last 12 months" });
  return list;
}

/** A period from its key; anything unknown is the last 30 days. Months follow the server's time zone. */
export function periodFor(key: string | undefined, now = new Date()): Period {
  const rolling = /^(7|30|90|365)d$/.exec(key ?? "");
  if (rolling) {
    const days = Number(rolling[1]);
    return { key: key!, label: days === 365 ? "Last 12 months" : `Last ${days} days`, from: new Date(now.getTime() - days * DAY_MS), to: now };
  }
  if (key === "month") return { key, label: `${monthLabel(now)} so far`, from: new Date(now.getFullYear(), now.getMonth(), 1), to: now };
  const m = /^m:(\d{4})-(\d{2})$/.exec(key ?? "");
  if (m) {
    const from = new Date(Number(m[1]), Number(m[2]) - 1, 1);
    const end = new Date(Number(m[1]), Number(m[2]), 1);
    if (from.getTime() < now.getTime() && Number(m[2]) >= 1 && Number(m[2]) <= 12) return { key: key!, label: monthLabel(from), from, to: end.getTime() < now.getTime() ? end : now };
  }
  return { key: "30d", label: "Last 30 days", from: new Date(now.getTime() - 30 * DAY_MS), to: now };
}

/** Local midnights from the day `from` falls in up to `to`; null past 31 days (too many to draw). */
export function dayStarts(from: Date, to: Date): Date[] | null {
  const out: Date[] = [];
  for (let d = new Date(from.getFullYear(), from.getMonth(), from.getDate()); d.getTime() < to.getTime(); d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
    out.push(d);
    if (out.length > 31) return null;
  }
  return out;
}

/** Overlapping or touching outages as one (they shouldn't overlap, but a backfill could make them). */
function merged(list: Interval[], now: Date): { s: number; e: number; open: boolean }[] {
  const sorted = list.map((o) => ({ s: o.startedAt.getTime(), e: (o.endedAt ?? now).getTime(), open: o.endedAt === null })).sort((a, b) => a.s - b.s);
  const out: { s: number; e: number; open: boolean }[] = [];
  for (const o of sorted) {
    const last = out.at(-1);
    if (last && o.s <= last.e) {
      last.e = Math.max(last.e, o.e);
      last.open ||= o.open;
    } else out.push({ ...o });
  }
  return out;
}

const overlap = (s1: number, e1: number, s2: number, e2: number) => Math.max(0, Math.min(e1, e2) - Math.max(s1, s2));

/**
 * Availability over [from, to) of one device or check, from its outages. Only the time since
 * `coveredFrom` counts (when it was added, or when outage tracking began), so a device added last
 * week isn't credited with a perfect month.
 */
export function computeUptime(list: Interval[], from: Date, to: Date, coveredFrom: Date, now = new Date(), days: Date[] | null = null): Uptime {
  const start = Math.max(from.getTime(), coveredFrom.getTime());
  const end = Math.min(to.getTime(), now.getTime());
  const covered = Math.max(0, end - start);
  let down = 0;
  let count = 0;
  let longest = 0;
  let ongoing = false;
  const spans = merged(list, now);
  for (const o of spans) {
    if (o.e <= start || o.s >= end) continue;
    down += overlap(o.s, o.e, start, end);
    count++;
    longest = Math.max(longest, o.e - o.s);
    if (o.open && end >= now.getTime() - 5 * 60_000) ongoing = true;
  }
  const perDay = days
    ? days.map((d, i) => {
        const ds = Math.max(d.getTime(), start);
        const de = Math.min(days[i + 1]?.getTime() ?? new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(), end);
        const dayCovered = Math.max(0, de - ds);
        const dayDown = dayCovered ? spans.reduce((sum, o) => sum + overlap(o.s, o.e, ds, de), 0) : 0;
        return { day: d, coveredSec: Math.round(dayCovered / 1000), downSec: Math.round(dayDown / 1000) };
      })
    : null;
  return {
    coveredSec: Math.round(covered / 1000),
    downSec: Math.round(down / 1000),
    outages: count,
    longestSec: Math.round(longest / 1000),
    ongoing,
    availability: covered > 0 ? Math.max(0, 1 - down / covered) : null,
    days: perDay,
  };
}

/**
 * "99.986%": rounded down, so a report never shows a device as meeting a target it missed, and
 * "100%" only when there was no downtime at all.
 */
export function formatAvailability(v: number | null): string {
  if (v === null) return "—";
  if (v >= 1) return "100%";
  const floored = Math.floor(v * 100_000) / 1000;
  return `${floored.toFixed(3).replace(/0{1,2}$/, "")}%`;
}

export const SLA_TARGETS = ["99", "99.5", "99.9", "99.95", "99.99"] as const;
