import type { Metadata } from "next";
import { db } from "@/db";
import { devices, subnets } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Page, PageHead } from "@/components/bits";
import { HoverLink } from "@/components/interactive";
import { MapLegend, NetworkMap } from "@/components/network-map";
import { requireUser } from "@/lib/auth";
import { physicalTree, subnetTree, type MapDevice } from "@/lib/topology";
import { Notice } from "@/ui/notice";
import { color, mix, radius, s, space } from "@/ui/theme";

export const metadata: Metadata = { title: "Network map" };

const VIEWS = [
  { value: "physical", label: "Physical", hint: "Switches and APs with what's plugged into them, and Hyper-V hosts with their VMs." },
  { value: "subnets", label: "Subnets", hint: "The gateway, each subnet, and the devices in it." },
] as const;

export default async function MapPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  await requireUser();
  const sp = await searchParams;
  const [rows, subnetRows] = await Promise.all([
    db()
      .select({
        id: devices.id,
        ip: devices.ip,
        name: devices.name,
        hostname: devices.hostname,
        sysName: devices.sysName,
        kind: devices.kind,
        status: devices.status,
        monitored: devices.monitored,
        vendor: devices.vendor,
        mac: devices.mac,
        latencyMs: devices.latencyMs,
        subnetId: devices.subnetId,
        uplinkDeviceId: devices.uplinkDeviceId,
        uplinkPort: devices.uplinkPort,
      })
      .from(devices),
    db().select({ id: subnets.id, cidr: subnets.cidr, name: subnets.name, vlan: subnets.vlan }).from(subnets),
  ]);
  const list = rows as MapDevice[];
  const physical = physicalTree(list, subnetRows);
  // Physical is the default once anything has been located on a switch or AP.
  const view = sp.view === "subnets" || sp.view === "physical" ? sp.view : physical.located ? "physical" : "subnets";
  const roots = view === "physical" ? physical.roots : subnetTree(list, subnetRows).roots;
  const hint = VIEWS.find((v) => v.value === view)!.hint;

  return (
    <Page>
      <AutoRefresh seconds={60} />
      <PageHead title="Network map" intro={hint} />

      <div style={s.between(space.sm)}>
        <nav aria-label="Map view" style={{ display: "inline-flex", padding: 4, gap: 4, borderRadius: radius.pill, background: color.sunken }}>
          {VIEWS.map((v) => {
            const on = v.value === view;
            return (
              <HoverLink
                key={v.value}
                href={`/map?view=${v.value}`}
                aria-current={on ? "page" : undefined}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  minHeight: 36,
                  padding: "0 16px",
                  borderRadius: radius.pill,
                  background: on ? color.surface : "transparent",
                  boxShadow: on ? `0 1px 3px ${mix(color.ink, 15)}` : "none",
                  color: on ? color.ink : color.muted,
                  fontWeight: on ? 700 : 600,
                  fontSize: "0.9rem",
                  textDecoration: "none",
                }}
                hoverStyle={on ? undefined : { color: color.ink }}
              >
                {v.label}
              </HoverLink>
            );
          })}
        </nav>
        <MapLegend />
      </div>

      {view === "physical" && physical.unplaced > 0 ? (
        <Notice tone="info">
          {physical.located} device{physical.located === 1 ? " is" : "s are"} placed on a switch port or AP; {physical.unplaced} aren&apos;t located yet. Devices are placed from the MAC tables of
          switches that answer SNMP, and from UniFi. Adding SNMP to the remaining switches (and the firewall) fills in more.
        </Notice>
      ) : null}

      <NetworkMap key={view} roots={roots} emptyHint="No devices yet. Add a subnet to sweep, or connect Active Directory or UniFi." />
    </Page>
  );
}
