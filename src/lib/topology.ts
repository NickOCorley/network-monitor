/**
 * Builds the network map's trees from device rows. Pure functions: the map page loads the rows.
 *
 * Physical view: switches and APs with what's plugged into them (uplinks learned from switch MAC
 * tables and UniFi), and everything not located yet grouped by subnet. Devices that share one switch
 * port are drawn as what they most likely are: behind the AP or switch on that port, VMs under their
 * host, a PC behind its desk phone, or else boxed together under the port.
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
  os?: string | null;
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

/* ------------------------------ Shared switch ports ------------------------------ */

/** Hypervisor MAC prefixes (Hyper-V, VMware, VirtualBox, QEMU/KVM, Xen, Proxmox, Parallels, Virtual PC). */
const VM_MAC = /^(00:15:5d|00:0c:29|00:50:56|00:05:69|08:00:27|52:54:00|00:16:3e|bc:24:11|00:1c:42|00:03:ff)/;
const VM_VENDOR = /hyper-v|vmware|virtualbox|qemu|xen|proxmox|parallels/i;
const isVirtual = (d: MapDevice) => d.kind === "vm" || VM_MAC.test(d.mac ?? "") || VM_VENDOR.test(d.vendor ?? "");
/** What can run VMs. */
const HOST_KINDS: DeviceKind[] = ["hypervisor", "server", "workstation", "storage", "unknown"];

export type PortRole = "vm" | "behind" | "phone";
export type SharedPorts = {
  /** Device → the device on the same switch port that it sits behind. */
  anchor: Map<number, { to: number; role: PortRole }>;
  /** VM hosts found this way, with their badge ("Hyper-V host"). */
  hosts: Map<number, string>;
  /** Ports whose devices are only boxed together: `${switchId}|${port}`. */
  boxed: Set<string>;
};

const portKey = (d: MapDevice) => (d.uplinkDeviceId && d.uplinkPort && d.uplinkPort !== "Wi-Fi" ? `${d.uplinkDeviceId}|${d.uplinkPort}` : null);

/**
 * Works out what several devices learned on one switch port are. A switch's MAC table only says which
 * port a MAC arrived on, so several MACs on one port mean one thing is passing traffic for the rest:
 *  - one switch, AP, router or firewall on the port: the others are behind it (an AP's Wi-Fi clients);
 *  - a hypervisor, or a single physical machine among VM MACs: a VM host and its VMs;
 *  - one desk phone: a PC plugged into the phone's PC port;
 *  - anything else (most likely an unmanaged switch): boxed together under the port.
 * `keep` (the gateway) is never put behind something else.
 */
export function sharedPorts(devices: MapDevice[], keep?: number): SharedPorts {
  const at = new Map<string, MapDevice[]>();
  for (const d of devices) {
    const k = portKey(d);
    if (k) at.set(k, [...(at.get(k) ?? []), d]);
  }
  const out: SharedPorts = { anchor: new Map(), hosts: new Map(), boxed: new Set() };
  const put = (list: MapDevice[], to: MapDevice, role: PortRole) => {
    for (const d of list) if (d.id !== to.id && d.id !== keep) out.anchor.set(d.id, { to: to.id, role });
  };
  for (const [key, list] of at) {
    if (list.length < 2) continue;
    const infra = list.filter((d) => INFRA.includes(d.kind));
    if (infra.length === 1) {
      put(list, infra[0]!, "behind");
      continue;
    }
    if (infra.length === 0) {
      const hypervisors = list.filter((d) => d.kind === "hypervisor");
      const physical = list.filter((d) => !isVirtual(d));
      const host =
        hypervisors.length === 1 ? hypervisors[0]! : physical.length === 1 && physical.length < list.length && HOST_KINDS.includes(physical[0]!.kind) ? physical[0]! : null;
      if (host) {
        put(list, host, "vm");
        const hyperV = /windows|hyper-v/i.test(host.os ?? "") || list.some((d) => d.id !== host.id && (d.mac ?? "").startsWith("00:15:5d"));
        out.hosts.set(host.id, hyperV ? "Hyper-V host" : "VM host");
        continue;
      }
      const phones = list.filter((d) => d.kind === "phone");
      if (phones.length === 1) {
        put(list, phones[0]!, "phone");
        continue;
      }
    }
    out.boxed.add(key);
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

/** Switch port descriptions, keyed `${switchId}|${port name}`. */
export type PortAliases = Map<string, string>;

export function physicalTree(devices: MapDevice[], subnets: MapSubnet[], portAliases: PortAliases = new Map()): { roots: MapNode[]; located: number; unplaced: number; gateway?: GatewayPlacement } {
  const byId = new Map(devices.map((d) => [d.id, d]));
  const gw = findGateway(devices, subnets);
  const shared = sharedPorts(devices, gw?.id);
  const parent = new Map<number, number>();
  for (const d of devices) {
    const p = shared.anchor.get(d.id)?.to ?? d.uplinkDeviceId;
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
  const onPath = new Set<number>();
  for (let p = gw?.id; p !== undefined; p = parent.get(p)) onPath.add(p);

  /** Its second line and the tooltip's "why it's here": its own port, or the device on that port it sits behind. */
  const placement = (d: MapDevice, up: MapDevice | undefined): { sub: string; where: string | null } => {
    if (!up) return { sub: d.ip, where: null };
    const a = shared.anchor.get(d.id);
    const onPort = d.uplinkPort ? ` (${d.uplinkPort})` : "";
    if (a?.to === up.id) {
      if (a.role === "vm") return { sub: `${d.ip} · VM`, where: `VM on ${nameOf(up)}: seen on the same switch port${onPort}` };
      if (a.role === "phone") return { sub: `${d.ip} · via phone`, where: `Plugged into the PC port of ${nameOf(up)}: seen on the same switch port${onPort}` };
      return { sub: `${d.ip} · via ${nameOf(up)}`, where: `Behind ${nameOf(up)}: seen on the same switch port${onPort}${up.kind === "ap" ? ", so most likely one of its Wi-Fi clients" : ""}` };
    }
    return { sub: d.uplinkPort ? `${d.ip} · ${d.uplinkPort}` : d.ip, where: seenOn(d.uplinkPort, up) };
  };

  const build = (d: MapDevice, inBox = false): MapNode => {
    const list = (kids.get(d.id) ?? []).sort(byKindThenIp);
    // Devices that share one of this switch's ports and nothing explains: boxed together under the port.
    const boxes = new Map<string, MapDevice[]>();
    const direct: MapDevice[] = [];
    for (const c of list) {
      const k = portKey(c);
      if (k && shared.boxed.has(k) && c.uplinkDeviceId === d.id) boxes.set(c.uplinkPort!, [...(boxes.get(c.uplinkPort!) ?? []), c]);
      else direct.push(c);
    }
    const children: MapNode[] = [
      ...[...boxes].map(([port, members]): MapNode => ({
        id: `p${d.id}|${port}`,
        kind: "group",
        label: port,
        // The counts line already says how many; the switch's description says what's there.
        sub: portAliases.get(`${d.id}|${port}`) || "Shared port",
        detail: [`All seen on ${port} of ${nameOf(d)}: most likely an unmanaged switch, or a device passing traffic through`],
        counts: countsOf(members),
        href: `/devices/${d.id}`,
        path: members.some((m) => onPath.has(m.id)),
        children: capLeaves(
          members.map((m) => build(m, true)),
          `/devices/${d.id}`,
        ),
      })),
      ...direct.map((c) => build(c)),
    ];
    const up = parent.has(d.id) ? byId.get(parent.get(d.id)!)! : undefined;
    const { sub, where } = placement(d, up);
    // Inside a port box the port is already the box's name.
    const node = deviceNode(d, inBox ? d.ip : sub, capLeaves(children, `/devices/${d.id}`));
    if (list.length) node.counts = countsOf(list);
    const host = shared.hosts.get(d.id);
    if (host) {
      node.badge = host;
      const vms = list.filter((c) => shared.anchor.get(c.id)?.role === "vm").length;
      node.detail = [`Likely a ${host}: ${vms} VM${vms === 1 ? "" : "s"} share${vms === 1 ? "s" : ""} its switch port`, ...(node.detail ?? [])];
    }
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

  const out: MapNode[] = placedRoots.map((d) => build(d));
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
  const byId = new Map(devices.map((d) => [d.id, d]));
  const gateway = findGateway(devices, subnets);
  const shared = sharedPorts(devices, gateway?.id);
  // VM → its host (same switch port), to nest VMs under their host.
  const hosts = new Map([...shared.anchor].filter(([, a]) => a.role === "vm").map(([id, a]) => [id, a.to]));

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
        const node = deviceNode(d, sub, vms.map((v) => deviceNode(v, `${v.ip} · VM`)));
        if (vms.length) node.counts = countsOf(vms);
        const badge = shared.hosts.get(d.id);
        if (badge) node.badge = badge;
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
