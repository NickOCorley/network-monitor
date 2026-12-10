/**
 * NetBIOS node status (NBSTAT, UDP 137). Windows answers with its computer name, domain or
 * workgroup, and the MAC address of the adapter. Unlike ARP this works across subnets and through
 * Docker's NAT, so it's how scanned Windows hosts and Hyper-V VMs get a MAC (and so a vendor).
 * Windows allows it where "File and Printer Sharing" is on (domain networks, usually). Samba
 * answers too, but with a zero MAC, which is ignored.
 */
import dgram from "node:dgram";
import { macFromBytes } from "@/lib/net";

export type NetbiosInfo = { name: string | null; domain: string | null; mac: string | null };

// Wildcard name "*" in NetBIOS first-level encoding: each nibble + 'A', padded to 16 bytes with NULs.
const WILDCARD = Buffer.from(`CK${"A".repeat(30)}`, "ascii");

function request(id: number): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(id, 0);
  header.writeUInt16BE(0x0000, 2); // flags: query
  header.writeUInt16BE(1, 4); // one question
  return Buffer.concat([header, Buffer.from([0x20]), WILDCARD, Buffer.from([0x00, 0x00, 0x21, 0x00, 0x01])]); // NBSTAT, IN
}

/** Parses a node status response. Exported for tests. */
export function parseNbstat(buf: Buffer): NetbiosInfo | null {
  if (buf.length < 57) return null;
  let off = 12;
  // Skip the answer name (labels, or a compression pointer).
  while (off < buf.length) {
    const len = buf[off]!;
    if (len === 0) {
      off += 1;
      break;
    }
    if ((len & 0xc0) === 0xc0) {
      off += 2;
      break;
    }
    off += len + 1;
  }
  if (buf.readUInt16BE(off) !== 0x21) return null;
  off += 10; // type, class, ttl, rdlength
  const count = buf[off];
  if (count === undefined) return null;
  off += 1;
  let name: string | null = null;
  let domain: string | null = null;
  for (let i = 0; i < count; i++) {
    if (off + 18 > buf.length) return null;
    const n = buf.toString("latin1", off, off + 15).trim();
    const suffix = buf[off + 15]!;
    const group = (buf.readUInt16BE(off + 16) & 0x8000) !== 0;
    if (suffix === 0x00 && !group && !name) name = n;
    if (suffix === 0x00 && group && !domain) domain = n;
    off += 18;
  }
  const mac = off + 6 <= buf.length ? macFromBytes(buf.subarray(off, off + 6)) : null;
  return { name, domain, mac };
}

/** Asks one host. Resolves null on no answer within `timeoutMs`. */
export function nbstat(ip: string, timeoutMs = 1000): Promise<NetbiosInfo | null> {
  return new Promise((resolve) => {
    const sock = dgram.createSocket("udp4");
    const id = Math.floor(Math.random() * 0xffff);
    let done = false;
    const finish = (v: NetbiosInfo | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.close();
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    sock.on("error", () => finish(null));
    sock.on("message", (msg, rinfo) => {
      if (rinfo.address !== ip || msg.length < 2 || msg.readUInt16BE(0) !== id) return;
      finish(parseNbstat(msg));
    });
    sock.send(request(id), 137, ip, (err) => err && finish(null));
  });
}
