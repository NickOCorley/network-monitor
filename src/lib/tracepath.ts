/** Parses `tracepath -n` (Linux) and `tracert -d` (Windows) output into hops. Pure, for the trace route tool. */

export type Hop = { hop: number; addr: string | null; ms: number | null; reached: boolean };

/**
 * " 2:  10.5.10.1   0.511ms reached" → { hop: 2, addr: "10.5.10.1", ms: 0.511, reached: true }.
 * tracepath repeats a hop when the path MTU changes; the first line for each hop is kept.
 */
export function parseTracepath(out: string): Hop[] {
  const hops = new Map<number, Hop>();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+):\s+(\S+)(?:\s+([\d.]+)ms)?(.*)$/.exec(line);
    if (!m || m[2] === "[LOCALHOST]") continue;
    const hop = Number(m[1]);
    if (hops.has(hop)) continue;
    const none = m[2] === "no";
    hops.set(hop, { hop, addr: none ? null : m[2]!, ms: m[3] ? Number(m[3]) : null, reached: /\breached\b/.test(m[4] ?? "") });
  }
  return [...hops.values()].sort((a, b) => a.hop - b.hop);
}

/**
 * Windows `tracert -d` output: "  2     4 ms     3 ms    <1 ms  192.168.1.254" → hop 2 at 192.168.1.254,
 * the fastest of its three replies. "  5     *        *        *     Request timed out." is a hop with
 * no reply. The trace reached `target` when a hop answered from it.
 */
export function parseTracert(out: string, target: string): Hop[] {
  const hops: Hop[] = [];
  for (const line of out.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+((?:(?:<?\d+\s*ms|\*)\s+){3})(.*)$/.exec(line);
    if (!m) continue;
    const times = [...m[2]!.matchAll(/<?(\d+)\s*ms/g)].map((t) => (t[0].startsWith("<") ? 0.5 : Number(t[1])));
    const addr = /(\d{1,3}(?:\.\d{1,3}){3}|[0-9a-f]*:[0-9a-f:]+)/i.exec(m[3] ?? "")?.[1] ?? null;
    hops.push({ hop: Number(m[1]), addr, ms: times.length ? Math.min(...times) : null, reached: addr !== null && addr === target && !/reports:/i.test(m[3] ?? "") });
  }
  return hops;
}

/** Display lines: names after addresses, and runs of unanswered hops as one line. */
export function hopLines(hops: Hop[], names: Map<string, string>): string[] {
  const lines: string[] = [];
  for (let i = 0; i < hops.length; i++) {
    const h = hops[i]!;
    if (!h.addr) {
      let j = i;
      while (j + 1 < hops.length && !hops[j + 1]!.addr) j++;
      lines.push(`${j > i ? `${h.hop}–${hops[j]!.hop}` : String(h.hop)}`.padStart(5) + "  no reply");
      i = j;
      continue;
    }
    const name = names.get(h.addr);
    lines.push(`${String(h.hop).padStart(5)}  ${h.addr}${name && name !== h.addr ? ` (${name})` : ""}${h.ms !== null ? `  ${h.ms < 10 ? h.ms.toFixed(1) : Math.round(h.ms)} ms` : ""}${h.reached ? "  ← reached" : ""}`);
  }
  return lines;
}
