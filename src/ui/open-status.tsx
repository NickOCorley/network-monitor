"use client";

/**
 * Overhead Zero design system · open-status (live "Open now" line) · v1
 * Source of truth: overhead-zero/design-system/modules/open-status.tsx. Copy verbatim to src/ui/open-status.tsx.
 *
 * "Open now · until 5:00 PM" / "Closed · opens tomorrow at 8:30 AM", worked out in the BUSINESS's
 * time zone whatever the visitor's. Computed after mount (a prerendered page must never bake in a
 * stale time); until then it shows `fallback` (e.g. "Mon–Fri 8am–5pm").
 *
 *   <OpenStatus hours={site.weeklyHours} timeZone="America/Chicago" fallback={site.hours} />
 */
import { useEffect, useState, type ReactNode } from "react";

/** Sunday-first, 7 entries. 24h "HH:MM"; null = closed that day. Closing after midnight isn't supported. */
export type WeeklyHours = readonly { open: string | null; close: string | null }[];

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

const toMinutes = (hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return h * 60 + m;
};

export const formatTime = (hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

export function computeOpenStatus(hours: WeeklyHours, timeZone: string, now = new Date()): { open: boolean; text: string } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));

  const today = hours[day];
  if (today?.open && today.close) {
    if (minutes >= toMinutes(today.open) && minutes < toMinutes(today.close)) return { open: true, text: `Open now · until ${formatTime(today.close)}` };
    if (minutes < toMinutes(today.open)) return { open: false, text: `Closed · opens today at ${formatTime(today.open)}` };
  }
  for (let i = 1; i <= 7; i++) {
    const next = hours[(day + i) % 7];
    if (next?.open) return { open: false, text: `Closed · opens ${i === 1 ? "tomorrow" : DAYS[(day + i) % 7]} at ${formatTime(next.open)}` };
  }
  return { open: false, text: "Closed" };
}

export function OpenStatus({
  hours,
  timeZone,
  fallback,
  onDark = false,
}: {
  hours: WeeklyHours;
  timeZone: string;
  /** Shown before the status is computed. */
  fallback?: ReactNode;
  onDark?: boolean;
}) {
  const [status, setStatus] = useState<{ open: boolean; text: string } | null>(null);

  useEffect(() => {
    const tick = () => setStatus(computeOpenStatus(hours, timeZone));
    tick();
    const id = window.setInterval(tick, 60_000);
    return () => window.clearInterval(id);
  }, [hours, timeZone]);

  // Status dots are fixed traffic-light colors on purpose: they mean open/closed, not brand.
  const dot = status?.open ? "#22c55e" : "#f59e0b";
  return (
    <span aria-live="polite" style={{ display: "inline-flex", alignItems: "center", gap: 8, color: "inherit", opacity: onDark ? 0.9 : 1 }}>
      <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 99, flex: "none", background: status ? dot : "transparent", boxShadow: status ? `0 0 0 3px ${dot}33` : "none" }} />
      {status?.text ?? fallback ?? ""}
    </span>
  );
}
