/**
 * Parsers for tshark's output: PDML (the packet details tree), the -z statistics tables, follow
 * streams, and the one-packet pcap the bytes view reads. Pure, so they're tested without tshark.
 */

/* ------------------------------------------------------------------ PDML */

export type DetailNode = {
  /** The field name ("ip.src"), or "" for text lines (an HTTP header line). */
  name: string;
  /** What Wireshark shows: "Source Address: 10.0.0.1". */
  label: string;
  /** The field's value as a filter would compare it ("10.0.0.1"), when it has one. */
  value?: string;
  /** Bytes of the packet this covers, for highlighting in the hex view. */
  pos: number;
  size: number;
  children: DetailNode[];
};

const ENTITIES: Record<string, string> = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e] ?? m;
  });

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w.:-]+)="([^"]*)"/g)) out[m[1]!] = decode(m[2]!);
  return out;
}

/** The protocol tree of the first packet in a PDML document (without tshark's "General information"). */
export function parsePdml(xml: string): DetailNode[] {
  const roots: DetailNode[] = [];
  // Open elements; null for ones that are skipped (hidden), so their children are skipped too.
  const stack: (DetailNode | null)[] = [];
  let inPacket = false;
  for (const m of xml.matchAll(/<(\/?)(packet|proto|field)\b([^>]*?)(\/?)>/g)) {
    const [, close, tag, rest, selfClose] = m as unknown as [string, string, string, string, string];
    if (tag === "packet") {
      if (close) break;
      inPacket = true;
      continue;
    }
    if (!inPacket) continue;
    if (close) {
      stack.pop();
      continue;
    }
    const a = attrs(rest);
    const parent = stack.length ? stack[stack.length - 1] : undefined;
    const skip = parent === null || a.hide === "yes" || (tag === "proto" && a.name === "geninfo");
    let node: DetailNode | null = null;
    if (!skip) {
      const label = a.showname || (a.name && a.show !== undefined ? `${a.name}: ${a.show}` : (a.show ?? a.name ?? ""));
      node = { name: a.name ?? "", label: label.replace(/\\r\\n$|\r?\n$/, ""), pos: Number(a.pos) || 0, size: Number(a.size) || 0, children: [] };
      if (tag === "field" && a.name && a.show !== undefined && a.showname) node.value = a.show;
      if (parent) parent.children.push(node);
      else roots.push(node);
    }
    if (!selfClose) stack.push(node);
  }
  return roots;
}

/* ------------------------------------------------------------------ one-packet pcap */

/** The bytes of the first packet in a classic pcap file (as `tshark -F pcap -w -` writes it). */
export function firstPacketBytes(buf: Uint8Array): Uint8Array | null {
  if (buf.length < 24 + 16) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const magic = dv.getUint32(0, true);
  const little = magic === 0xa1b2c3d4 || magic === 0xa1b23c4d;
  const big = magic === 0xd4c3b2a1 || magic === 0x4d3cb2a1;
  if (!little && !big) return null;
  const incl = dv.getUint32(24 + 8, little);
  if (24 + 16 + incl > buf.length) return null;
  return buf.slice(24 + 16, 24 + 16 + incl);
}

/* ------------------------------------------------------------------ statistics */

/** "57 kB", "9374 bytes", "1,234 bytes", "1.2 MB" → bytes. tshark uses SI units. */
export function parseSize(s: string): number {
  const m = /^([\d.,]+)\s*(bytes|[kKMGT]i?B)?$/.exec(s.trim());
  if (!m) return 0;
  const n = Number(m[1]!.replace(/,/g, ""));
  const unit = m[2] ?? "bytes";
  const pow = { bytes: 0, k: 1, K: 1, M: 2, G: 3, T: 4 }[unit === "bytes" ? "bytes" : unit[0]!] ?? 0;
  return Math.round(n * (unit.includes("i") ? 1024 : 1000) ** pow);
}

export type Conversation = { a: string; b: string; framesAtoB: number; bytesAtoB: number; framesBtoA: number; bytesBtoA: number; frames: number; bytes: number; start: number; duration: number };
export type Endpoint = { address: string; frames: number; bytes: number; txFrames: number; txBytes: number; rxFrames: number; rxBytes: number };
export type ProtocolRow = { depth: number; name: string; frames: number; bytes: number };
export type WindowStats = { protocols: ProtocolRow[]; ip: Conversation[]; tcp: Conversation[]; udp: Conversation[]; endpoints: Endpoint[] };

const SIZE = String.raw`([\d.,]+\s+(?:bytes|[kKMGT]i?B))`;
// "<-" is B to A, "->" is A to B, in tshark's columns.
const CONV_RE = new RegExp(String.raw`^(\S+)\s+<->\s+(\S+)\s+(\d+)\s+${SIZE}\s+(\d+)\s+${SIZE}\s+(\d+)\s+${SIZE}\s+([\d.]+)\s+([\d.]+)\s*$`);
const ENDPOINT_RE = new RegExp(String.raw`^(\S+)\s+(\d+)\s+${SIZE}\s+(\d+)\s+${SIZE}\s+(\d+)\s+${SIZE}\s*$`);
const PHS_RE = /^(\s*)(\.\.\.)?(\S+)\s+frames:(\d+)\s+bytes:(\d+)\s*$/;

/** Splits tshark's -z output into its tables, keyed by title ("TCP Conversations"). */
function sections(text: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  let title: string | null = null;
  let lines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^={10,}$/.test(line.trim())) {
      if (title) out.set(title, lines);
      title = null;
      lines = [];
      continue;
    }
    // The first line with text after a rule is the table's title.
    if (title === null) {
      if (line.trim()) title = line.trim();
      continue;
    }
    lines.push(line);
  }
  if (title) out.set(title, lines);
  return out;
}

export function parseStats(text: string): WindowStats {
  const sec = sections(text);
  const conv = (title: string): Conversation[] =>
    (sec.get(title) ?? []).flatMap((l) => {
      const m = CONV_RE.exec(l);
      if (!m) return [];
      return [
        {
          a: m[1]!,
          b: m[2]!,
          framesBtoA: Number(m[3]),
          bytesBtoA: parseSize(m[4]!),
          framesAtoB: Number(m[5]),
          bytesAtoB: parseSize(m[6]!),
          frames: Number(m[7]),
          bytes: parseSize(m[8]!),
          start: Number(m[9]),
          duration: Number(m[10]),
        },
      ];
    });
  const endpoints = (sec.get("IPv4 Endpoints") ?? []).flatMap((l) => {
    const m = ENDPOINT_RE.exec(l);
    if (!m) return [];
    return [{ address: m[1]!, frames: Number(m[2]), bytes: parseSize(m[3]!), txFrames: Number(m[4]), txBytes: parseSize(m[5]!), rxFrames: Number(m[6]), rxBytes: parseSize(m[7]!) }];
  });
  const protocols: ProtocolRow[] = [];
  for (const l of sec.get("Protocol Hierarchy Statistics") ?? []) {
    const m = PHS_RE.exec(l);
    // "..." marks levels too deep for tshark's column: left out.
    if (!m || m[2]) continue;
    protocols.push({ depth: Math.floor(m[1]!.length / 2), name: m[3]!, frames: Number(m[4]), bytes: Number(m[5]) });
  }
  return { protocols, ip: conv("IPv4 Conversations"), tcp: conv("TCP Conversations"), udp: conv("UDP Conversations"), endpoints };
}

/* ------------------------------------------------------------------ follow stream */

export type StreamChunk = { from: 0 | 1; data: Uint8Array };
export type FollowedStream = { nodes: [string, string]; chunks: StreamChunk[] };

const hexBytes = (h: string) => {
  const out = new Uint8Array(h.length >> 1);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};

/** `tshark -z follow,tcp,raw,N`: one hex line per chunk; node 1's lines start with a tab. */
export function parseFollowRaw(text: string): FollowedStream {
  const nodes: [string, string] = ["", ""];
  const chunks: StreamChunk[] = [];
  let body = false;
  for (const line of text.split(/\r?\n/)) {
    const node = /^Node ([01]): (.*)$/.exec(line);
    if (node) {
      nodes[Number(node[1]) as 0 | 1] = node[2]!.trim();
      if (node[1] === "1") body = true;
      continue;
    }
    if (!body) continue;
    if (/^={10,}/.test(line)) break;
    const m = /^(\t?)([0-9a-f]+)$/i.exec(line);
    if (m && m[2]!.length % 2 === 0) chunks.push({ from: m[1] ? 1 : 0, data: hexBytes(m[2]!) });
  }
  return { nodes, chunks };
}
