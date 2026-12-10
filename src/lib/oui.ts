/**
 * The IEEE MAC address registry, kept in Postgres and held in memory for vendorFromMac (src/lib/net.ts).
 * The "oui" job downloads the three public IEEE lists weekly: MA-L (the classic 24-bit OUIs),
 * MA-M (28-bit) and MA-S (36-bit). Without internet access the curated list in net.ts still works.
 */
import { count, sql } from "drizzle-orm";
import { db } from "@/db";
import { ouiVendors } from "@/db/schema";

const SOURCES = [
  { url: "https://standards-oui.ieee.org/oui/oui.csv", digits: 6 },
  { url: "https://standards-oui.ieee.org/oui28/mam.csv", digits: 7 },
  { url: "https://standards-oui.ieee.org/oui36/oui36.csv", digits: 9 },
] as const;

const state = globalThis as unknown as { __nmOui?: Map<string, string> };

/** Splits one CSV line, honoring quotes and doubled quotes. */
function csvFields(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** "Raspberry Pi Trading Ltd" → "Raspberry Pi Trading"; "Cisco Systems, Inc" → "Cisco Systems". */
export function tidyVendor(name: string): string {
  let v = name.replace(/\s+/g, " ").trim();
  for (let i = 0; i < 4; i++) {
    v = v.replace(/[\s,.]+$/, "");
    v = v.replace(/[\s,]+(inc|incorporated|corp|corporation|co|company|ltd|limited|llc|gmbh|ag|sa|s\.a|bv|b\.v|oy|ab|pty|plc|srl|kg|a\/s)$/i, "");
  }
  return v || name.trim();
}

/** Parses an IEEE registry CSV: Registry,Assignment,Organization Name,Organization Address. */
export function parseRegistry(csv: string, digits: number): [string, string][] {
  const out: [string, string][] = [];
  for (const line of csv.split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    const [, assignment, org] = csvFields(line);
    const prefix = assignment?.trim().toLowerCase();
    if (!prefix || prefix.length !== digits || !/^[0-9a-f]+$/.test(prefix) || !org?.trim()) continue;
    if (/^private$/i.test(org.trim())) continue;
    out.push([prefix, tidyVendor(org)]);
  }
  return out;
}

/** Loads the registry from the database into memory. Returns the number of prefixes. */
export async function loadOui(): Promise<number> {
  const rows = await db().select().from(ouiVendors);
  state.__nmOui = new Map(rows.map((r) => [r.prefix, r.vendor]));
  return rows.length;
}

export async function ouiCount(): Promise<number> {
  const [row] = await db().select({ n: count() }).from(ouiVendors);
  return row?.n ?? 0;
}

async function download(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "User-Agent": "network-monitor (self-hosted)" }, signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`${new URL(url).pathname}: HTTP ${res.status}`);
  return res.text();
}

/** Downloads the IEEE lists and replaces the table in one transaction. */
export async function updateOui(): Promise<string> {
  const lists = await Promise.all(SOURCES.map(async (s) => parseRegistry(await download(s.url), s.digits)));
  const all = new Map<string, string>();
  for (const list of lists) for (const [p, v] of list) all.set(p, v);
  // A truncated download shouldn't wipe a good table.
  if (lists[0]!.length < 10_000) throw new Error(`The IEEE list looked incomplete (${lists[0]!.length} entries). Kept the previous one.`);

  const rows = [...all].map(([prefix, vendor]) => ({ prefix, vendor }));
  await db().transaction(async (tx) => {
    await tx.execute(sql`truncate ${ouiVendors}`);
    for (let i = 0; i < rows.length; i += 2000) await tx.insert(ouiVendors).values(rows.slice(i, i + 2000));
  });
  state.__nmOui = all;
  return `${all.size.toLocaleString("en-US")} vendor prefixes (${lists.map((l) => l.length.toLocaleString("en-US")).join(" / ")} MA-L / MA-M / MA-S)`;
}
