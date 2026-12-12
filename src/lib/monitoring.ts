/**
 * Which devices are monitored. Three things decide, strongest first:
 *   1. A hidden MAC address (hiddenMacs): never monitored, left out of lists, wherever it turns up.
 *   2. A person's choice on the device (monitorOverride): always, or never, monitored.
 *   3. The device-type rule (Settings → Monitored devices): types left unticked are hidden.
 * The outcome is stored on each device (`monitored`, `hidden`) so every page, job and the API read
 * one answer. Discovery (sweeps, MAC and name lookups, SNMP discovery) runs on every device whatever
 * the answer, so a device identified later as a monitored type starts being monitored by itself.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { hiddenMacs, type DeviceHiddenReason, type DeviceKind } from "@/db/schema";
import { config } from "./config";

/** SQL for "this device's type isn't monitored". */
function kindSkipped() {
  const skip = config.skipKinds;
  return skip.length ? sql`d.kind in (${sql.join(skip.map((k) => sql`${k}`), sql`, `)})` : sql`false`;
}

/** Works the rules out again for every device. Cheap (one statement); returns how many devices changed. */
export async function applyMonitoringRules(): Promise<number> {
  const skipped = kindSkipped();
  const rows = await db().execute(sql`
    with calc as (
      select d.id,
        case
          when d.mac is not null and exists (select 1 from hidden_macs h where h.mac = d.mac) then 'mac'
          when d.monitor_override is null and ${skipped} then 'kind'
        end as hidden,
        case
          when d.mac is not null and exists (select 1 from hidden_macs h where h.mac = d.mac) then false
          when d.monitor_override is not null then d.monitor_override
          else not (${skipped})
        end as monitored
      from devices d
    )
    update devices set hidden = calc.hidden, monitored = calc.monitored
    from calc
    where devices.id = calc.id and (devices.hidden is distinct from calc.hidden or devices.monitored is distinct from calc.monitored)
    returning devices.id`);
  return (rows as unknown as unknown[]).length;
}

/** The answer for a device about to be created, so it's never checked or listed before the next full pass. */
export async function monitoringFor(d: { mac: string | null; kind: DeviceKind; monitorOverride?: boolean | null }): Promise<{ hidden: DeviceHiddenReason | null; monitored: boolean }> {
  if (d.mac && (await db().select({ mac: hiddenMacs.mac }).from(hiddenMacs).where(eq(hiddenMacs.mac, d.mac)).limit(1)).length) return { hidden: "mac", monitored: false };
  if (d.monitorOverride !== undefined && d.monitorOverride !== null) return { hidden: null, monitored: d.monitorOverride };
  return config.skipKinds.includes(d.kind) ? { hidden: "kind", monitored: false } : { hidden: null, monitored: true };
}

export async function isMacHidden(mac: string | null | undefined): Promise<boolean> {
  if (!mac) return false;
  return (await db().select({ mac: hiddenMacs.mac }).from(hiddenMacs).where(eq(hiddenMacs.mac, mac)).limit(1)).length > 0;
}
