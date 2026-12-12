/**
 * SNMP client wrapper (net-snmp): v1, v2c and v3. Reads the system group, interfaces
 * (ifTable + ifXTable), the switch forwarding table (Q-BRIDGE / BRIDGE MIB) and the ARP table.
 */
import * as snmp from "net-snmp";
import type { SnmpProfile } from "@/db/schema";
import { macFromBytes } from "@/lib/net";

const OID = {
  sysDescr: "1.3.6.1.2.1.1.1.0",
  sysObjectID: "1.3.6.1.2.1.1.2.0",
  sysUpTime: "1.3.6.1.2.1.1.3.0",
  sysContact: "1.3.6.1.2.1.1.4.0",
  sysName: "1.3.6.1.2.1.1.5.0",
  sysLocation: "1.3.6.1.2.1.1.6.0",
  // ifTable columns
  ifDescr: "1.3.6.1.2.1.2.2.1.2",
  ifType: "1.3.6.1.2.1.2.2.1.3",
  ifSpeed: "1.3.6.1.2.1.2.2.1.5",
  ifPhysAddress: "1.3.6.1.2.1.2.2.1.6",
  ifAdminStatus: "1.3.6.1.2.1.2.2.1.7",
  ifOperStatus: "1.3.6.1.2.1.2.2.1.8",
  ifLastChange: "1.3.6.1.2.1.2.2.1.9",
  ifInOctets: "1.3.6.1.2.1.2.2.1.10",
  ifInUcastPkts: "1.3.6.1.2.1.2.2.1.11",
  ifInDiscards: "1.3.6.1.2.1.2.2.1.13",
  ifInErrors: "1.3.6.1.2.1.2.2.1.14",
  ifOutOctets: "1.3.6.1.2.1.2.2.1.16",
  ifOutUcastPkts: "1.3.6.1.2.1.2.2.1.17",
  ifOutDiscards: "1.3.6.1.2.1.2.2.1.19",
  ifOutErrors: "1.3.6.1.2.1.2.2.1.20",
  // EtherLike-MIB: dot3StatsDuplexStatus, indexed by ifIndex. 1 unknown, 2 half, 3 full.
  dot3StatsDuplexStatus: "1.3.6.1.2.1.10.7.2.1.19",
  // ifXTable columns
  ifName: "1.3.6.1.2.1.31.1.1.1.1",
  ifHCInOctets: "1.3.6.1.2.1.31.1.1.1.6",
  ifHCInUcastPkts: "1.3.6.1.2.1.31.1.1.1.7",
  ifHCOutOctets: "1.3.6.1.2.1.31.1.1.1.10",
  ifHCOutUcastPkts: "1.3.6.1.2.1.31.1.1.1.11",
  ifHighSpeed: "1.3.6.1.2.1.31.1.1.1.15",
  ifAlias: "1.3.6.1.2.1.31.1.1.1.18",
  // Bridge / forwarding tables
  dot1dBasePortIfIndex: "1.3.6.1.2.1.17.1.4.1.2",
  dot1dTpFdbPort: "1.3.6.1.2.1.17.4.3.1.2",
  dot1qTpFdbPort: "1.3.6.1.2.1.17.7.1.2.2.1.2",
  // ENTITY-MIB: physical component → interface (value is the ifIndex OID, 1.3.6.1.2.1.2.2.1.1.<ifIndex>)
  entAliasMappingIdentifier: "1.3.6.1.2.1.47.1.3.2.1.2",
  // ARP
  ipNetToMediaPhysAddress: "1.3.6.1.2.1.4.22.1.2",
  // ipAddrTable: the device's own addresses → interface index
  ipAdEntIfIndex: "1.3.6.1.2.1.4.20.1.2",
} as const;

export type Session = ReturnType<typeof snmp.createSession>;

const authMap = {
  md5: snmp.AuthProtocols.md5,
  sha: snmp.AuthProtocols.sha,
  sha256: snmp.AuthProtocols.sha256,
  sha512: snmp.AuthProtocols.sha512,
} as const;
const privMap = {
  des: snmp.PrivProtocols.des,
  aes: snmp.PrivProtocols.aes,
  aes256b: snmp.PrivProtocols.aes256b,
  aes256r: snmp.PrivProtocols.aes256r,
} as const;

export type Credentials = Pick<SnmpProfile, "version" | "community" | "username" | "authProtocol" | "authKey" | "privProtocol" | "privKey" | "port">;

function openSession(ip: string, p: Credentials, timeout: number): Session {
  const common = { port: p.port, timeout, retries: 1, backoff: 1, idBitsSize: 32 as const };
  let session: Session;
  if (p.version === "3") {
    const hasAuth = p.authProtocol !== "none" && p.authKey;
    const hasPriv = hasAuth && p.privProtocol !== "none" && p.privKey;
    session = snmp.createV3Session(
      ip,
      {
        name: p.username,
        level: hasPriv ? snmp.SecurityLevel.authPriv : hasAuth ? snmp.SecurityLevel.authNoPriv : snmp.SecurityLevel.noAuthNoPriv,
        ...(hasAuth ? { authProtocol: authMap[p.authProtocol as keyof typeof authMap], authKey: p.authKey } : {}),
        ...(hasPriv ? { privProtocol: privMap[p.privProtocol as keyof typeof privMap], privKey: p.privKey } : {}),
      },
      { ...common, version: snmp.Version3 },
    );
  } else {
    session = snmp.createSession(ip, p.community, { ...common, version: p.version === "1" ? snmp.Version1 : snmp.Version2c });
  }
  // Socket errors are emitted as events; without a listener they would crash the process.
  session.on("error", () => {});
  return session;
}

export async function withSession<T>(ip: string, p: Credentials, timeout: number, fn: (s: Session) => Promise<T>): Promise<T> {
  const session = openSession(ip, p, timeout);
  try {
    return await fn(session);
  } finally {
    try {
      session.close();
    } catch {
      // already closed
    }
  }
}

export function get(session: Session, oids: string[]): Promise<(snmp.Varbind | null)[]> {
  return new Promise((resolve, reject) => {
    session.get(oids, (error, varbinds) => {
      if (error) return reject(error);
      resolve((varbinds ?? []).map((vb) => (snmp.isVarbindError(vb) ? null : vb)));
    });
  });
}

/**
 * Walks one table column. Returns [index suffix after the column OID, value]. A timeout rejects: a
 * half-read table would look like ports or MACs that went away.
 */
export function walk(session: Session, oid: string, limit = 20000): Promise<[string, snmp.VarbindValue | undefined][]> {
  const rows: [string, snmp.VarbindValue | undefined][] = [];
  return new Promise((resolve, reject) => {
    session.subtree(
      oid,
      20,
      (varbinds) => {
        const before = rows.length;
        for (const vb of varbinds) {
          if (snmp.isVarbindError(vb)) continue;
          rows.push([vb.oid.slice(oid.length + 1), vb.value]);
        }
        // Some agents answer past the end of their MIB with noSuchObject at the same OID instead of
        // endOfMibView, which would ask for that OID again forever.
        if (rows.length >= limit || rows.length === before) return true;
      },
      // A column the device doesn't implement ends the walk with an error: treat it as empty.
      (error: Error | null) => (error?.name === "RequestTimedOutError" ? reject(new Error(`SNMP timed out reading ${oid} after ${rows.length} rows`)) : resolve(rows)),
    );
  });
}

export const text = (v: unknown): string => (Buffer.isBuffer(v) ? v.toString("utf8").replace(/\0+$/, "").trim() : v === undefined || v === null ? "" : String(v));

/** Counter64 arrives as a big-endian Buffer of up to 8 bytes; Counter32/Gauge as numbers. */
export function toNumber(v: unknown): number | null {
  if (typeof v === "number") return v;
  if (typeof v === "bigint") return Number(v);
  if (Buffer.isBuffer(v)) {
    let n = 0n;
    for (const b of v) n = (n << 8n) | BigInt(b);
    return Number(n);
  }
  return null;
}

export type SystemInfo = {
  sysDescr: string;
  sysObjectId: string;
  sysName: string;
  sysLocation: string;
  sysContact: string;
  uptimeSec: number | null;
};

/** One GET for the system group. Throws if the device doesn't answer with these credentials. */
export async function getSystem(ip: string, p: Credentials, timeout = 2000): Promise<SystemInfo> {
  return withSession(ip, p, timeout, async (s) => {
    const [descr, objectId, uptime, contact, name, location] = await get(s, [
      OID.sysDescr,
      OID.sysObjectID,
      OID.sysUpTime,
      OID.sysContact,
      OID.sysName,
      OID.sysLocation,
    ]);
    if (!descr && !name) throw new Error("No system information returned");
    const ticks = toNumber(uptime?.value);
    return {
      sysDescr: text(descr?.value),
      sysObjectId: text(objectId?.value),
      sysName: text(name?.value),
      sysLocation: text(location?.value),
      sysContact: text(contact?.value),
      uptimeSec: ticks === null ? null : Math.floor(ticks / 100),
    };
  });
}

export type IfRow = {
  ifIndex: number;
  name: string;
  alias: string;
  descr: string;
  type: number | null;
  speedMbps: number | null;
  mac: string | null;
  adminUp: boolean | null;
  operUp: boolean | null;
  inOctets: number | null;
  outOctets: number | null;
  inErrors: number | null;
  outErrors: number | null;
  inDiscards: number | null;
  outDiscards: number | null;
  /** Unicast packets, for error and discard rates. */
  inPkts: number | null;
  outPkts: number | null;
  /** sysUpTime (hundredths of a second) at the last link change: moves even when a link bounces between two polls. */
  lastChange: number | null;
  duplex: "half" | "full" | null;
  /** True when the octet counters are 64-bit (ifHC*), so wraps are not a concern. */
  hc: boolean;
  /**
   * False for ports the hardware doesn't have: stackable switches list every port of the largest
   * model for every stack position (8 × (48 + 4) on a 24-port Cisco SMB switch).
   */
  present: boolean;
};

// ethernetCsmacd, fastEther, fastEtherFX, gigabitEthernet.
const ETHERNET_TYPES = new Set([6, 62, 69, 117]);
const duplexOf = (v: number | null): "half" | "full" | null => (v === 2 ? "half" : v === 3 ? "full" : null);

/** ifOperStatus notPresent(6): "some component is missing". */
const NOT_PRESENT = 6;
const IF_INDEX_OID = "1.3.6.1.2.1.2.2.1.1.";

/** ifIndexes that ENTITY-MIB ties to a physical component, or null when the device maps none. */
async function physicalIfIndexes(s: Session): Promise<Set<number> | null> {
  const out = new Set<number>();
  for (const [, v] of await walk(s, OID.entAliasMappingIdentifier)) {
    const oid = text(v).replace(/^\./, "");
    if (!oid.startsWith(IF_INDEX_OID)) continue;
    const n = Number(oid.slice(IF_INDEX_OID.length));
    if (Number.isInteger(n)) out.add(n);
  }
  return out.size ? out : null;
}

export async function getInterfaces(ip: string, p: Credentials, timeout = 4000): Promise<IfRow[]> {
  return withSession(ip, p, timeout, async (s) => {
    const cols = {} as Record<keyof typeof OID, Map<number, snmp.VarbindValue | undefined>>;
    const want = [
      "ifDescr",
      "ifType",
      "ifSpeed",
      "ifPhysAddress",
      "ifAdminStatus",
      "ifOperStatus",
      "ifLastChange",
      "ifInOctets",
      "ifInErrors",
      "ifInDiscards",
      "ifOutOctets",
      "ifOutErrors",
      "ifOutDiscards",
      "ifName",
      "ifAlias",
      "ifHighSpeed",
      "dot3StatsDuplexStatus",
      ...(p.version === "1" ? (["ifInUcastPkts", "ifOutUcastPkts"] as const) : (["ifHCInOctets", "ifHCOutOctets", "ifHCInUcastPkts", "ifHCOutUcastPkts"] as const)),
    ] as const;
    for (const key of want) {
      const rows = await walk(s, OID[key]);
      cols[key] = new Map(rows.map(([idx, v]) => [Number(idx), v]));
    }
    const indexes = [...(cols.ifDescr?.keys() ?? [])].filter((i) => Number.isInteger(i)).sort((a, b) => a - b);
    const rows: IfRow[] = indexes.map((i) => {
      const c = (k: keyof typeof OID) => cols[k]?.get(i);
      const hcIn = toNumber(c("ifHCInOctets"));
      const hcOut = toNumber(c("ifHCOutOctets"));
      const high = toNumber(c("ifHighSpeed"));
      const low = toNumber(c("ifSpeed"));
      const phys = c("ifPhysAddress");
      const admin = toNumber(c("ifAdminStatus"));
      const oper = toNumber(c("ifOperStatus"));
      return {
        ifIndex: i,
        descr: text(c("ifDescr")),
        name: text(c("ifName")) || text(c("ifDescr")),
        alias: text(c("ifAlias")),
        type: toNumber(c("ifType")),
        speedMbps: high ? high : low ? Math.round(low / 1_000_000) : null,
        mac: Buffer.isBuffer(phys) ? macFromBytes(phys) : null,
        adminUp: admin === null ? null : admin === 1,
        operUp: oper === null ? null : oper === 1,
        inOctets: hcIn ?? toNumber(c("ifInOctets")),
        outOctets: hcOut ?? toNumber(c("ifOutOctets")),
        inErrors: toNumber(c("ifInErrors")),
        outErrors: toNumber(c("ifOutErrors")),
        inDiscards: toNumber(c("ifInDiscards")),
        outDiscards: toNumber(c("ifOutDiscards")),
        inPkts: toNumber(c("ifHCInUcastPkts")) ?? toNumber(c("ifInUcastPkts")),
        outPkts: toNumber(c("ifHCOutUcastPkts")) ?? toNumber(c("ifOutUcastPkts")),
        lastChange: toNumber(c("ifLastChange")),
        duplex: duplexOf(toNumber(c("dot3StatsDuplexStatus"))),
        hc: hcIn !== null && hcOut !== null,
        present: oper !== NOT_PRESENT,
      };
    });
    // Some switches report missing ports as plain "down" but list the real ones in ENTITY-MIB. Only
    // trust that list when it covers every port with a link: a partial one would hide real ports.
    const eth = rows.filter((r) => r.present && r.type !== null && ETHERNET_TYPES.has(r.type));
    const physical = eth.length ? await physicalIfIndexes(s) : null;
    if (physical && eth.some((r) => physical.has(r.ifIndex)) && eth.every((r) => !r.operUp || physical.has(r.ifIndex))) {
      for (const r of eth) if (!physical.has(r.ifIndex)) r.present = false;
    }
    return rows;
  });
}

export type FdbRow = { mac: string; vlan: number | null; ifIndex: number | null };

/** MACs learned per port. Tries the VLAN-aware Q-BRIDGE table first, then the classic BRIDGE table. */
export async function getFdb(ip: string, p: Credentials, timeout = 4000): Promise<FdbRow[]> {
  return withSession(ip, p, timeout, async (s) => {
    const portMap = new Map((await walk(s, OID.dot1dBasePortIfIndex)).map(([idx, v]) => [Number(idx), toNumber(v)]));
    const toIfIndex = (bridgePort: number | null) => (bridgePort === null ? null : (portMap.get(bridgePort) ?? bridgePort));

    const out: FdbRow[] = [];
    const q = await walk(s, OID.dot1qTpFdbPort);
    for (const [idx, v] of q) {
      const parts = idx.split(".").map(Number);
      if (parts.length !== 7) continue;
      const mac = macFromBytes(parts.slice(1));
      const port = toNumber(v);
      if (mac && port) out.push({ mac, vlan: parts[0] ?? null, ifIndex: toIfIndex(port) });
    }
    if (out.length) return out;

    const d = await walk(s, OID.dot1dTpFdbPort);
    for (const [idx, v] of d) {
      const parts = idx.split(".").map(Number);
      if (parts.length !== 6) continue;
      const mac = macFromBytes(parts);
      const port = toNumber(v);
      if (mac && port) out.push({ mac, vlan: null, ifIndex: toIfIndex(port) });
    }
    return out;
  });
}

/** The device's own IPv4 addresses and the interface each lives on (ipAddrTable). */
export async function getOwnAddresses(ip: string, p: Credentials, timeout = 4000): Promise<{ ip: string; ifIndex: number }[]> {
  return withSession(ip, p, timeout, async (s) => {
    const rows = await walk(s, OID.ipAdEntIfIndex);
    const out: { ip: string; ifIndex: number }[] = [];
    for (const [idx, v] of rows) {
      const n = toNumber(v);
      if (idx.split(".").length === 4 && n !== null) out.push({ ip: idx, ifIndex: n });
    }
    return out;
  });
}

/** IP → MAC from a router, firewall or L3 switch ARP table. */
export async function getArp(ip: string, p: Credentials, timeout = 4000): Promise<{ ip: string; mac: string }[]> {
  return withSession(ip, p, timeout, async (s) => {
    const rows = await walk(s, OID.ipNetToMediaPhysAddress);
    const out: { ip: string; mac: string }[] = [];
    for (const [idx, v] of rows) {
      const parts = idx.split(".");
      if (parts.length !== 5 || !Buffer.isBuffer(v)) continue;
      const mac = macFromBytes(v);
      if (mac) out.push({ ip: parts.slice(1).join("."), mac });
    }
    return out;
  });
}
