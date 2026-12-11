/**
 * Builds the network map's trees from device rows. Pure functions: the map page loads the rows.
 *
 * Physical view: switches and APs with what's plugged into them (uplinks learned from switch MAC
 * tables and UniFi), Hyper-V hosts with their VMs, and everything not located yet grouped by subnet.
 * Subnets view: the gateway, each subnet, and the devices in it.
 */
import type { DeviceKind } from "./kinds";
import { cidrContains, ipSortKey, parseCidr } from "./net";

export type MapStatus = "up" | "down" | "unknown" | "paused";

export type MapNode = {
  id: string;
  kind: DeviceKind | "subnet" | "group";
  label: string;
  /** Second line: IP, CIDR, port. */
  sub?: string;
  /** Extra lines for the tooltip. */
  detail?: string[];
  status?: MapStatus;
  href?: string;
  counts?: { up: number; down: number; total: number };
  /** Short tag beside the name ("Gateway"). */
  badge?: string;
  /** On the way to the gateway: the line from its parent is highlighted. */
  path?: boolean;
  children: MapNode[];
};

/** What the page says about the gateway's place on the physical map. */
export type GatewayPlacement = { name: string; ip: string; parent?: { name: string; kind: DeviceKind }; port?: string | null };

export type MapDevice = {
  id: number;
  ip: string;
  name: string | null;
  hostname: string | null;
  sysName: string | null;
  kind: DeviceKind;
  status: "up" | "down" | "unknown";
  monitored: boolean;
  vendor: string | null;
  mac: string | null;
  latencyMs: number | null;
  subnetId: number | null;
  uplinkDeviceId: number | null;
  uplinkPort: string | null;
  /** Other addresses of the same box (merged devices). */
  otherIps?: string[];
};

export type MapSubnet = { id: number; cidr: string; name: string; vlan: number | null };

const INFRA: DeviceKind[] = ["firewall", "router", "switch", "ap"];
const KIND_ORDER: DeviceKind[] = ["firewall", "router", "switch", "ap", "hypervisor", "server", "storage", "vm", "workstation", "printer", "phone", "iot", "unknown"];
/** Leaf lists longer than this are cut, with a "+N more" link. */
export const LEAF_LIMIT = 14;

const nameOf = (d: MapDevice) => d.name || d.hostname?.split(".")[0] || d.sysName || d.ip;
const statusOf = (d: MapDevice): MapStatus => (d.monitored ? d.status : "paused");
const byKindThenIp = (a: MapDevice, b: MapDevice) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || ipSortKey(a.ip) - ipSortKey(b.ip);

function countsOf(list: MapDevice[]) {
  return { up: list.filter((d) => d.monitored && d.status === "up").length, down: list.filter((d) => d.monitored && d.status === "down").length, total: list.length };
}

function deviceNode(d: MapDevice, sub: string | undefined, children: MapNode[] = []): MapNode {
  return {
    id: `d${d.id}`,
    kind: d.kind,
    label: nameOf(d),
    sub,
    detail: [d.ip, ...(d.otherIps ?? []).map((ip) => `also ${ip}`), d.hostname && d.hostname.split(".")[0] !== nameOf(d) ? d.hostname : null, d.mac, d.vendor, d.status === "up" && d.latencyMs !== null ? `${Number(d.latencyMs.toFixed(1))} ms` : null].filter((x): x is string => Boolean(x)),
    status: statusOf(d),
    href: `/devices/${d.id}`,
    children,
  };
}

/** Caps a leaf list, keeping branches. */
function capLeaves(children: MapNode[], moreHref: string): MapNode[] {
  const branches = children.filter((c) => c.children.length);
  const leaves = children.filter((c) => !c.children.length);
  if (leaves.length <= LEAF_LIMIT) return children;
  // The gateway is never cut.
  const shown = [...leaves.filter((c) => c.badge), ...leaves.filter((c) => !c.badge)].slice(0, LEAF_LIMIT - 1);
  const rest = leaves.length - shown.length;
  return [...branches, ...shown, { id: `${moreHref}#more`, kind: "group", label: `+${rest} more`, sub: "Show in the device list", href: moreHref, children: [] }];
}

/** VM → Hyper-V host: a VM learned on the same switch port as a host is running on it. */
function vmHosts(devices: MapDevice[]): Map<number, number> {
  const hostAt = new Map<string, number>();
  for (const d of devices) if (d.kind === "hypervisor" && d.uplinkDeviceId) hostAt.set(`${d.uplinkDeviceId}|${d.uplinkPort ?? ""}`, d.id);
  const out = new Map<number, number>();
  for (const d of devices) {
    if (d.kind !== "vm" || !d.uplinkDeviceId) continue;
    const host = hostAt.get(`${d.uplinkDeviceId}|${d.uplinkPort ?? ""}`);
    if (host) out.set(d.id, host);
  }
  return out;
}

/**
 * The gateway: a firewall or router at a subnet's first address, else any firewall or router, else a
 * device at a first address whose name says it's one (a firewall that hides its MAC and SNMP stays "unknown").
 */
export function findGateway(devices: MapDevice[], subnets: MapSubnet[]): MapDevice | undefined {
  const firstAddress = (d: MapDevice) =>
    subnets.some((sn) => {
      const c = parseCidr(sn.cidr);
      return c && cidrContains(c, d.ip) && ipSortKey(d.ip) === ipSortKey(sn.cidr.split("/")[0]!) + 1;
    });
  const gateways = devices.filter((d) => d.kind === "firewall" || d.kind === "router");
  return (
    gateways.find(firstAddress) ??
    gateways[0] ??
    devices.find((d) => firstAddress(d) && /firewall|sonicwall|sophos|fortigate|pfsense|opnsense|router|gateway|\b(fw|gw|rtr)\d*\b/i.test(`${d.name ?? ""} ${d.hostname ?? ""} ${d.sysName ?? ""}`))
  );
}

const GATEWAY_NOTE = "Gateway: traffic to other networks and the internet leaves here";

/** "Seen on Port 24 of Core switch" / "On Wi-Fi via Office AP". */
function seenOn(port: string | null, parent: MapDevice): string {
  if (port === "Wi-Fi") return `On Wi-Fi via ${nameOf(parent)}`;
  return port ? `Seen on ${port} of ${nameOf(parent)}` : `Seen behind ${nameOf(parent)}`;
}

export function physicalTree(devices: MapDevice[], subnets: MapSubnet[]): { roots: MapNode[]; located: number; unplaced: number; gateway?: GatewayPlacement } {
  const byId = new Map(devices.map((d) => [d.id, d]));
  const hosts = vmHosts(devices);
  const parent = new Map<number, number>();
  for (const d of devices) {
    const p = hosts.get(d.id) ?? d.uplinkDeviceId;
    if (p && p !== d.id && byId.has(p)) parent.set(d.id, p);
  }
  // Drop edges that would make a loop (two switches that each see the other on a port).
  for (const d of devices) {
    const seen = new Set<number>([d.id]);
    for (let p = parent.get(d.id); p !== undefined; p = parent.get(p)) {
      if (seen.has(p)) {
        parent.delete(d.id);
        break;
      }
      seen.add(p);
    }
  }
  const kids = new Map<number, MapDevice[]>();
  for (const [c, p] of parent) kids.set(p, [...(kids.get(p) ?? []), byId.get(c)!]);

  // The gateway and every switch between it and the top of its tree.
  const gw = findGateway(devices, subnets);
  const onPath = new Set<number>();
  for (let p = gw?.id; p !== undefined; p = parent.get(p)) onPath.add(p);

  const build = (d: MapDevice): MapNode => {
    const children = (kids.get(d.id) ?? []).sort(byKindThenIp).map(build);
    const onHost = hosts.has(d.id);
    const up = parent.has(d.id) ? byId.get(parent.get(d.id)!)! : undefined;
    const port = onHost ? `${d.ip} · VM` : d.uplinkPort && up ? `${d.ip} · ${d.uplinkPort}` : d.ip;
    const node = deviceNode(d, port, capLeaves(children, `/devices/${d.id}`));
    if (children.length) node.counts = countsOf(kids.get(d.id)!);
    // Why it's drawn here, for the tooltip.
    const where = onHost && up ? `VM on ${nameOf(up)} (same switch port)` : up ? seenOn(d.uplinkPort, up) : null;
    if (gw && d.id === gw.id) {
      node.badge = "Gateway";
      node.detail = [GATEWAY_NOTE, ...(where ? [where] : []), ...(node.detail ?? [])];
    } else if (where) node.detail = [where, ...(node.detail ?? [])];
    if (onPath.has(d.id)) {
      node.path = Boolean(up);
      if (gw && d.id !== gw.id) {
        const next = children.find((c) => c.path);
        const viaPort = parent.get(gw.id) === d.id ? gw.uplinkPort : null;
        node.detail = [viaPort ? `The gateway (${nameOf(gw)}) is on ${viaPort}` : `On the way to the gateway${next ? ` via ${next.label}` : ""}`, ...(node.detail ?? [])];
      }
    }
    return node;
  };

  const roots = devices.filter((d) => !parent.has(d.id));
  const placedRoots = roots.filter((d) => kids.has(d.id) || INFRA.includes(d.kind)).sort(byKindThenIp);
  const loose = roots.filter((d) => !kids.has(d.id) && !INFRA.includes(d.kind));

  const out: MapNode[] = placedRoots.map(build);
  if (loose.length) {
    const groups: MapNode[] = [];
    for (const sn of [...subnets].sort((a, b) => ipSortKey(a.cidr.split("/")[0]!) - ipSortKey(b.cidr.split("/")[0]!))) {
      const inSn = loose.filter((d) => d.subnetId === sn.id).sort(byKindThenIp);
      if (inSn.length) groups.push(subnetGroup(sn, inSn, inSn.map(looseNode)));
    }
    const other = loose.filter((d) => !d.subnetId || !subnets.some((s) => s.id === d.subnetId)).sort(byKindThenIp);
    if (other.length) groups.push({ id: "g-other", kind: "group", label: "Other addresses", sub: "Outside your subnets", counts: countsOf(other), href: "/devices?subnet=none", children: capLeaves(other.map(looseNode), "/devices?subnet=none") });
    out.push({ id: "g-unplaced", kind: "group", label: "Not located yet", sub: "No switch port or AP known", counts: countsOf(loose), children: groups });
  }
  const gwParent = gw && parent.has(gw.id) ? byId.get(parent.get(gw.id)!)! : undefined;
  const gateway: GatewayPlacement | undefined = gw ? { name: nameOf(gw), ip: gw.ip, parent: gwParent ? { name: nameOf(gwParent), kind: gwParent.kind } : undefined, port: gw.uplinkPort } : undefined;
  return { roots: out, located: parent.size, unplaced: loose.length, gateway };

  function looseNode(d: MapDevice): MapNode {
    const node = deviceNode(d, d.ip);
    if (gw && d.id === gw.id) {
      node.badge = "Gateway";
      node.detail = [GATEWAY_NOTE, ...(node.detail ?? [])];
    }
    return node;
  }
}

function subnetGroup(sn: MapSubnet, list: MapDevice[], children: MapNode[]): MapNode {
  return {
    id: `s${sn.id}`,
    kind: "subnet",
    label: sn.cidr,
    sub: [sn.name, sn.vlan !== null ? `VLAN ${sn.vlan}` : null].filter(Boolean).join(" · ") || undefined,
    counts: countsOf(list),
    href: `/devices?subnet=${sn.id}`,
    children: capLeaves(children, `/devices?subnet=${sn.id}`),
  };
}

export function subnetTree(devices: MapDevice[], subnets: MapSubnet[]): { roots: MapNode[] } {
  const hosts = vmHosts(devices);
  const byId = new Map(devices.map((d) => [d.id, d]));
  const gateway = findGateway(devices, subnets);

  const subnetNodes: MapNode[] = [];
  const sorted = [...subnets].sort((a, b) => ipSortKey(a.cidr.split("/")[0]!) - ipSortKey(b.cidr.split("/")[0]!));
  const groupFor = (list: MapDevice[]) => {
    const inGroup = new Set(list.map((d) => d.id));
    // VMs nest under their host when both are in this subnet.
    const vmsOf = new Map<number, MapDevice[]>();
    for (const d of list) {
      const h = hosts.get(d.id);
      if (h && inGroup.has(h)) vmsOf.set(h, [...(vmsOf.get(h) ?? []), d]);
    }
    const nested = new Set([...vmsOf.values()].flat().map((d) => d.id));
    return list
      .filter((d) => !nested.has(d.id) && d.id !== gateway?.id)
      .sort(byKindThenIp)
      .map((d) => {
        const vms = (vmsOf.get(d.id) ?? []).sort(byKindThenIp);
        const host = hosts.get(d.id);
        const sub = host && !inGroup.has(host) ? `${d.ip} · on ${nameOf(byId.get(host)!)}` : d.ip;
        const node = deviceNode(d, sub, vms.map((v) => deviceNode(v, v.ip)));
        if (vms.length) node.counts = countsOf(vms);
        return node;
      });
  };
  for (const sn of sorted) {
    const list = devices.filter((d) => d.subnetId === sn.id);
    subnetNodes.push(subnetGroup(sn, list, groupFor(list)));
  }
  const other = devices.filter((d) => (!d.subnetId || !subnets.some((s) => s.id === d.subnetId)) && d.id !== gateway?.id);
  if (other.length) subnetNodes.push({ id: "g-other", kind: "group", label: "Other addresses", sub: "Outside your subnets", counts: countsOf(other), href: "/devices?subnet=none", children: capLeaves(groupFor(other), "/devices?subnet=none") });

  if (!gateway) return { roots: subnetNodes };
  const root = deviceNode(gateway, gateway.ip, subnetNodes);
  root.badge = "Gateway";
  root.detail = [GATEWAY_NOTE, ...(root.detail ?? [])];
  root.counts = countsOf(devices);
  return { roots: [root] };
}
