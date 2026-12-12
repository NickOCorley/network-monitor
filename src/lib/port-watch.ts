/** Which ports get interface alerts. Pure: used by the poller and the device page. */

/** ifType ieee8023adLag. */
const LAG_TYPE = 161;
const LAG_NAME = /^(port-channel|po\d|bond\d|lag\s*\d|ae\d|trk\d|bridge-aggregation)/i;

type Port = { name: string; alias: string; descr: string; type: number | null };

/** A description someone gave the port, ignoring devices that copy the port's own name into ifAlias. */
export function portDescription(p: Pick<Port, "name" | "alias" | "descr">): string {
  const a = p.alias.trim();
  return a && a !== p.name && a !== p.descr ? a : "";
}

/**
 * Watched without anyone choosing: ports someone described (the usual way of marking an uplink or a
 * server port) and link aggregates. Access ports to desks stay quiet.
 */
export function watchedByDefault(p: Port): boolean {
  return Boolean(portDescription(p)) || p.type === LAG_TYPE || LAG_NAME.test(p.name);
}

export function isWatched(p: Port & { watch: boolean | null }): boolean {
  return p.watch ?? watchedByDefault(p);
}

/** "Gi1/0/48 (Uplink to FW)". */
export function portLabel(p: Pick<Port, "name" | "alias" | "descr">): string {
  const d = portDescription(p);
  return d ? `${p.name} (${d})` : p.name;
}
