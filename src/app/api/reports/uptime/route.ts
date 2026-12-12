/** The uptime report as CSV: the same period, target and filters as the Reports page. */
import { apiUser } from "@/lib/api-guard";
import { deviceUptime, internetUptime, readReportParams, serviceUptime, trackingStart, type UptimeRow } from "@/lib/uptime";

export const dynamic = "force-dynamic";

/** Quoted when needed; a leading = + - @ is defused so a spreadsheet doesn't run it as a formula. */
function cell(v: string | number | null): string {
  if (v === null) return "";
  let t = String(v);
  if (/^[=+\-@\t\r]/.test(t) && !/^-?\d+(\.\d+)?$/.test(t)) t = `'${t}`;
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

export async function GET(req: Request) {
  const user = await apiUser(req);
  if (user instanceof Response) return user;
  const now = new Date();
  const p = readReportParams(Object.fromEntries(new URL(req.url).searchParams), now);
  const since = await trackingStart();
  const [d, sv, inet] = await Promise.all([deviceUptime(p.period, p.search, since, now), serviceUptime(p.period, p.search, p.filtered, since, now), p.filtered ? null : internetUptime(p.period, since, now)]);
  const head = ["What", "Name", "Address or target", "Type", "Tags", "Availability %", "Meets target", "Downtime (minutes)", "Outages", "Longest outage (minutes)", "Down at end", "Counted from", "Period start", "Period end"];
  const line = (what: string, r: UptimeRow) =>
    [
      what,
      r.name,
      r.detail,
      r.type,
      r.tags.join("; "),
      r.availability === null ? null : (Math.floor(r.availability * 100_000) / 1000).toFixed(3),
      r.availability === null ? null : r.availability >= p.target ? "yes" : "no",
      (r.downSec / 60).toFixed(1),
      r.outages,
      (r.longestSec / 60).toFixed(1),
      r.ongoing ? "yes" : "no",
      new Date(Math.min(p.period.to.getTime(), now.getTime()) - r.coveredSec * 1000).toISOString(),
      p.period.from.toISOString(),
      p.period.to.toISOString(),
    ]
      .map(cell)
      .join(",");
  const body = [head.join(","), ...d.map((r) => line("Device", r)), ...sv.map((r) => line("Service check", r)), ...(inet ?? []).map((r) => line("Internet", r))].join("\r\n") + "\r\n";
  const file = `uptime_${p.period.key.replace(/[^\w-]/g, "")}_${now.toISOString().slice(0, 10)}.csv`;
  return new Response("﻿" + body, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${file}"`, "Cache-Control": "no-store" },
  });
}
