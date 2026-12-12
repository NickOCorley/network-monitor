"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { canonicalTags, deviceWhere, isFiltered, type DeviceSearch } from "@/lib/device-filters";
import { cleanTag, cleanTags } from "@/lib/tags";
import type { FormState } from "../actions";

/** Replaces one device's tags. */
export async function setDeviceTags(id: number, tags: string[]): Promise<FormState> {
  await requireUser();
  const clean = await canonicalTags(cleanTags(tags));
  await db().update(devices).set({ tags: clean }).where(eq(devices.id, id));
  revalidatePath(`/devices/${id}`);
  revalidatePath("/devices");
  return { ok: "Tags saved." };
}

/**
 * Adds a tag to, or removes it from, every device the list shows with these filters. Refuses an
 * unfiltered list for adding, so one click can't tag the whole inventory by accident.
 */
export async function bulkTag(search: DeviceSearch, tagInput: string, add: boolean): Promise<FormState> {
  await requireUser();
  const tag = cleanTag(tagInput);
  if (!tag) return { error: "Enter a tag." };
  if (add && !isFiltered(search)) return { error: "Filter the list first: adding a tag to every device at once is almost never meant." };
  const [canonical] = await canonicalTags([tag]);
  const where = and(...deviceWhere(search));
  const changed = add
    ? await db()
        .update(devices)
        .set({ tags: sql`array_append(${devices.tags}, ${canonical})` })
        .where(and(where, sql`not (${devices.tags} @> array[${canonical}]::text[])`, sql`cardinality(${devices.tags}) < 20`))
        .returning({ id: devices.id })
    : await db()
        .update(devices)
        .set({ tags: sql`array_remove(${devices.tags}, ${canonical})` })
        .where(and(where, sql`${devices.tags} @> array[${canonical}]::text[]`))
        .returning({ id: devices.id });
  revalidatePath("/devices");
  const n = changed.length;
  return { ok: `${add ? "Added" : "Removed"} "${canonical}" ${add ? "to" : "from"} ${n} device${n === 1 ? "" : "s"}.` };
}
