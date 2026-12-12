/** Helpers for the capture explorer in the browser: times in the portal's zone, Wireshark's colors, filters. Pure. */

/* ------------------------------------------------------------------ times */

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = tz + JSON.stringify(opts);
  let f = fmtCache.get(key);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat("en-US", { timeZone: tz, ...opts });
    } catch {
      f = new Intl.DateTimeFormat("en-US", opts);
    }
    fmtCache.set(key, f);
  }
  return f;
}

/** The wall clock in tz at instant ms, as its parts. */
function wall(ms: number, tz: string) {
  const p = Object.fromEntries(fmt(tz, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), s: Number(p.second) };
}

const offsetAt = (ms: number, tz: string) => {
  const w = wall(ms, tz);
  return Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
};

/** "2026-12-11T22:50" (a datetime-local value) in tz → ms since 1970. */
export function fromLocalInput(v: string, tz: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(v);
  if (!m) return null;
  const guess = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0));
  const first = guess - offsetAt(guess, tz);
  return guess - offsetAt(first, tz);
}

/** ms → "2026-12-11T22:50" in tz, for a datetime-local input. */
export function toLocalInput(ms: number, tz: string): string {
  const w = wall(ms, tz);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${w.y}-${p(w.mo)}-${p(w.d)}T${p(w.h)}:${p(w.mi)}`;
}

export const sameDay = (a: number, b: number, tz: string) => {
  const x = wall(a, tz);
  const y = wall(b, tz);
  return x.y === y.y && x.mo === y.mo && x.d === y.d;
};

/** "Dec 11, 22:50:59" or "22:50:59". */
export function clock(ms: number, tz: string, withDate = false): string {
  const t = fmt(tz, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(ms));
  return withDate ? `${fmt(tz, { month: "short", day: "numeric" }).format(new Date(ms))}, ${t}` : t;
}

/** A packet's time from tshark's epoch text ("1797029459.585061313"), to the microsecond. */
export function packetClock(epoch: string, tz: string, withDate = false): string {
  const [sec, frac = ""] = epoch.split(".");
  return `${clock(Number(sec) * 1000, tz, withDate)}.${(frac + "000000").slice(0, 6)}`;
}

export function span(sec: number): string {
  if (sec < 60) return `${sec} s`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  if (sec < 86400) return `${Math.round((sec / 3600) * 10) / 10} h`;
  return `${Math.round((sec / 86400) * 10) / 10} days`;
}

/* ------------------------------------------------------------------ Wireshark's coloring rules */

/** Wireshark's default coloring rules, by the name tshark reports (frame.coloring_rule.name): [background, text]. */
export const RULE_COLORS: Record<string, [string, string]> = {
  "Bad TCP": ["#12272e", "#f78787"],
  "HSRP State Change": ["#12272e", "#fffc9c"],
  "Spanning Tree Topology  Change": ["#12272e", "#fffc9c"],
  "OSPF State Change": ["#12272e", "#fffc9c"],
  "ICMP errors": ["#12272e", "#b7f774"],
  ARP: ["#faf0d7", "#12272e"],
  ICMP: ["#fce0ff", "#12272e"],
  "TCP RST": ["#a40000", "#fffc9c"],
  "SCTP ABORT": ["#a40000", "#fffc9c"],
  "TTL low or unexpected": ["#a40000", "#fffc9c"],
  "Checksum Errors": ["#12272e", "#f78787"],
  SMB: ["#feffd0", "#12272e"],
  HTTP: ["#e4ffc7", "#12272e"],
  DCERPC: ["#c797ff", "#12272e"],
  Routing: ["#fff3d6", "#12272e"],
  "TCP SYN/FIN": ["#a0a0a0", "#12272e"],
  TCP: ["#e7e6ff", "#12272e"],
  UDP: ["#daeeff", "#12272e"],
  Broadcast: ["#ffffff", "#babdb6"],
  "System Event": ["#e6e6e6", "#2d6d7b"],
};

/* ------------------------------------------------------------------ filters */

const PLAIN = /^[\w.:/-]+$/;

/** A display filter matching a field's value, as Wireshark's "Apply as Filter → Selected" makes it. */
export function fieldFilter(name: string, value: string): string | null {
  if (!name || name.startsWith("_ws.") || name === "geninfo") return null;
  if (value === "") return name;
  const v = value === "True" ? "1" : value === "False" ? "0" : value;
  return `${name} == ${PLAIN.test(v) ? v : JSON.stringify(v)}`;
}

/** "10.0.0.1:443" or "[2001:db8::1]:443" or "2001:db8::1:443" → address and port. */
function hostPort(s: string): { addr: string; port: string } | null {
  const m = /^\[?(.+?)\]?:(\d+)$/.exec(s.trim());
  return m ? { addr: m[1]!, port: m[2]! } : null;
}

/** A display filter for both directions of a TCP or UDP conversation, from Follow Stream's two ends. */
export function conversationFilter(proto: "tcp" | "udp", a: string, b: string): string | null {
  const x = hostPort(a);
  const y = hostPort(b);
  if (!x || !y) return null;
  const ip = x.addr.includes(":") ? "ipv6.addr" : "ip.addr";
  return `${ip} == ${x.addr} && ${ip} == ${y.addr} && ${proto}.port == ${x.port} && ${proto}.port == ${y.port}`;
}

/** The conversations table's ends ("10.0.0.1:443" or "10.0.0.1") as a display filter. */
export function pairFilter(kind: "ip" | "tcp" | "udp", a: string, b: string): string | null {
  if (kind === "ip") {
    const ip = a.includes(":") ? "ipv6.addr" : "ip.addr";
    return `${ip} == ${a} && ${ip} == ${b}`;
  }
  return conversationFilter(kind, a, b);
}

export const addressFilter = (a: string) => `${a.includes(":") ? "ipv6.addr" : "ip.addr"} == ${a}`;

/* ------------------------------------------------------------------ bytes */

export function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Printable ASCII, with line breaks kept and the rest as dots, as Follow Stream's ASCII view shows. */
export function asciiOf(data: Uint8Array): string {
  let s = "";
  for (const b of data) s += b === 10 || b === 13 || b === 9 || (b >= 32 && b < 127) ? String.fromCharCode(b) : ".";
  return s;
}

export const hex2 = (n: number) => n.toString(16).padStart(2, "0");
