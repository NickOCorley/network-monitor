/**
 * The device list's filters as SQL, shared by the list and by bulk changes (tagging every device the
 * list shows), so both always mean the same devices. Server only.
 */
import "server-only";
import { and, eq, ilike, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { DEVICE_KINDS, devices } from "@/db/schema";

export type DeviceSearch = { q?: string; status?: string; kind?: string; subnet?: string; source?: string; tag?: string };
export const FILTER_KEYS = ["q", "status", "kind", "subnet", "source", "tag"] as const;

export const isFiltered = (sp: DeviceSearch) => FILTER_KEYS.some((k) => Boolean(sp[k]?.trim()));

export function deviceWhere(sp: DeviceSearch): SQL[] {
  const q = sp.q?.trim() ?? "";
  // Merged addresses (another IP of the same box) are listed under their device, and match for it.
  const where: SQL[] = [isNull(devices.mergedIntoId)];
  const otherAddress = (cond: SQL) => sql`exists (select 1 from devices m where m.merged_into_id = ${devices.id} and ${cond})`;
  if (q) {
    const like = `%${q}%`;
    where.push(or(otherAddress(sql`m.ip ilike ${like}`), ilike(devices.ip, like), ilike(devices.name, like), ilike(devices.hostname, like), ilike(devices.mac, like), ilike(devices.sysName, like), ilike(devices.vendor, like), ilike(devices.os, like), ilike(devices.notes, like))!);
  }
  if (sp.status === "up" || sp.status === "down" || sp.status === "unknown") where.push(and(eq(devices.status, sp.status), eq(devices.monitored, true))!);
  // Hidden devices (a hidden MAC, or a type that isn't monitored) only show when asked for.
  if (sp.status === "hidden") where.push(isNotNull(devices.hidden));
  else if (sp.status === "hidden-mac" || sp.status === "hidden-kind") where.push(eq(devices.hidden, sp.status === "hidden-mac" ? "mac" : "kind"));
  else where.push(isNull(devices.hidden));
  if (sp.status === "paused") where.push(eq(devices.monitored, false));
  if (sp.status === "stale") where.push(sql`coalesce(${devices.lastSeenAt}, ${devices.firstSeenAt}) < now() - interval '14 days'`);
  if (sp.kind && (DEVICE_KINDS as readonly string[]).includes(sp.kind)) where.push(eq(devices.kind, sp.kind as (typeof DEVICE_KINDS)[number]));
  if (sp.subnet === "none") where.push(sql`${devices.subnetId} is null`);
  else if (sp.subnet && Number(sp.subnet)) where.push(or(eq(devices.subnetId, Number(sp.subnet)), otherAddress(sql`m.subnet_id = ${Number(sp.subnet)}`))!);
  if (sp.source) where.push(sql`${sp.source} = any(${devices.sources})`);
  if (sp.tag === "none") where.push(sql`cardinality(${devices.tags}) = 0`);
  else if (sp.tag) where.push(sql`${devices.tags} @> array[${sp.tag}]::text[]`);
  return where;
}

/** Every tag in use, with how many devices carry it, most used first. */
export async function allTags(): Promise<{ tag: string; count: number }[]> {
  const rows = (await db().execute(sql`
    select t as tag, count(*)::int as count
    from devices, unnest(tags) t
    where merged_into_id is null
    group by t
    order by count(*) desc, lower(t)
  `)) as unknown as { tag: string; count: number }[];
  return rows.map((r) => ({ tag: r.tag, count: Number(r.count) }));
}

/** Tags spelled the way they already exist ("critical" → "Critical"), so a filter finds them all. */
export async function canonicalTags(tags: string[]): Promise<string[]> {
  const existing = new Map((await allTags()).map((t) => [t.tag.toLowerCase(), t.tag]));
  return tags.map((t) => existing.get(t.toLowerCase()) ?? t);
}
