import type { Metadata } from "next";
import { db } from "@/db";
import { and, ne } from "drizzle-orm";
import { devices, interfaces, subnets } from "@/db/schema";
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
  {
    value: "physical",
    label: "Physical",
    hint: "How things are wired: the gateway at the top, the core switch it plugs into, and the other switches and APs branching out from it. Each device sits under the switch port or AP where its MAC address is seen; devices sharing one port sit behind the AP, VM host or phone on it, or are boxed together under the port.",
  },
  { value: "subnets", label: "Subnets", hint: "The gateway, each subnet, and the devices in it." },
] as const;

export default async function MapPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  await requireUser();
  const sp = await searchParams;
  const [rows, subnetRows, aliasRows] = await Promise.all([
    db()
      .select({
        id: devices.id,
        ip: devices.ip,
        name: devices.name,
        hostname: devices.hostname,
        sysName: devices.sysName,
        kind: devices.kind,
        os: devices.os,
        status: devices.status,
        monitored: devices.monitored,
        vendor: devices.vendor,
        mac: devices.mac,
        latencyMs: devices.latencyMs,
        subnetId: devices.subnetId,
        uplinkDeviceId: devices.uplinkDeviceId,
        uplinkPort: devices.uplinkPort,
        mergedIntoId: devices.mergedIntoId,
        hidden: devices.hidden,
      })
      .from(devices),
    db().select({ id: subnets.id, cidr: subnets.cidr, name: subnets.name, vlan: subnets.vlan }).from(subnets),
    // Port descriptions set on the switch ("AP Netgear Switch"), to name shared ports.
    db()
      .select({ deviceId: interfaces.deviceId, name: interfaces.name, alias: interfaces.alias })
      .from(interfaces)
      .where(and(ne(interfaces.alias, ""), ne(interfaces.name, ""))),
  ]);
  // Another address of the same box is folded into its device (shown in the hover details).
  const others = new Map<number, string[]>();
  for (const r of rows) if (r.mergedIntoId) others.set(r.mergedIntoId, [...(others.get(r.mergedIntoId) ?? []), r.ip]);
  const parentOf = new Map(rows.filter((r) => r.mergedIntoId).map((r) => [r.id, r.mergedIntoId!]));
  // Hidden devices are left off the map, except one that visible devices plug into (a hidden switch),
  // which stays so what hangs from it keeps its place.
  const holdsVisible = new Set(rows.filter((r) => !r.hidden && r.uplinkDeviceId).map((r) => parentOf.get(r.uplinkDeviceId!) ?? r.uplinkDeviceId!));
  const list: MapDevice[] = rows
    .filter((r) => !r.mergedIntoId && (!r.hidden || holdsVisible.has(r.id)))
    .map(({ mergedIntoId: _, hidden: __, ...r }) => ({ ...r, uplinkDeviceId: r.uplinkDeviceId ? (parentOf.get(r.uplinkDeviceId) ?? r.uplinkDeviceId) : null, otherIps: others.get(r.id) ?? [] }));
  const physical = physicalTree(list, subnetRows, new Map(aliasRows.map((a) => [`${a.deviceId}|${a.name}`, a.alias])));
  // Physical is the default once anything has been located on a switch or AP.
  const view = sp.view === "subnets" || sp.view === "physical" ? sp.view : physical.located ? "physical" : "subnets";
  const roots = view === "physical" ? physical.roots : subnetTree(list, subnetRows).roots;
  const hint = VIEWS.find((v) => v.value === view)!.hint;
  const gw = physical.gateway;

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
        <MapLegend backbone={view === "physical" && physical.backbone} />
      </div>

      <NetworkMap key={view} roots={roots} emptyHint="No devices yet. Add a subnet to sweep, or connect Active Directory or UniFi." />

      {view === "physical" && gw && !gw.located && physical.located > 0 ? (
        <Notice tone="info" title={`${gw.name} isn't on the map's backbone yet`}>
          {gw.name} ({gw.ip}) is your gateway, but no switch that answers SNMP sees it on a port, so the map can&apos;t tell which switch it plugs into. That switch is the core
          switch, and the others branch out from it. Turn on SNMP on that switch, or add it as a device with an SNMP profile.
        </Notice>
      ) : null}

      {view === "physical" && physical.unplaced > 0 ? (
        <Notice tone="info">
          {physical.located} device{physical.located === 1 ? " is" : "s are"} placed on a switch port or AP; {physical.unplaced} aren&apos;t located yet. Devices are placed from the MAC tables of
          switches that answer SNMP, and from UniFi. Turning on SNMP on more switches places more of them.
        </Notice>
      ) : null}
    </Page>
  );
}
