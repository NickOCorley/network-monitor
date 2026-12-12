/** Parses `tracepath -n` output into hops. Pure, for the trace route tool. */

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
