/** Prometheus text exposition format (version 0.0.4). Pure. */

export type Labels = Record<string, string | number | null | undefined>;
export type Sample = { labels?: Labels; value: number | null | undefined };
export type Family = { name: string; help: string; type: "gauge" | "counter"; samples: Sample[] };

/** Label values escape \, " and newlines; names are checked by the caller's constants. */
const escape = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");

function labelText(labels: Labels | undefined): string {
  const parts = Object.entries(labels ?? {})
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .map(([k, v]) => `${k}="${escape(String(v))}"`);
  return parts.length ? `{${parts.join(",")}}` : "";
}

const num = (v: number) => (Number.isNaN(v) ? "NaN" : v === Infinity ? "+Inf" : v === -Infinity ? "-Inf" : String(v));

/** Families without samples are left out; samples without a value too (Prometheus has no null). */
export function render(families: Family[]): string {
  const out: string[] = [];
  for (const f of families) {
    const rows = f.samples.filter((s) => s.value !== null && s.value !== undefined && Number.isFinite(s.value));
    if (!rows.length) continue;
    out.push(`# HELP ${f.name} ${f.help.replace(/\\/g, "\\\\").replace(/\n/g, "\\n")}`, `# TYPE ${f.name} ${f.type}`);
    for (const s of rows) out.push(`${f.name}${labelText(s.labels)} ${num(s.value!)}`);
  }
  return out.join("\n") + "\n";
}
