import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq, gt, lt, asc } from "drizzle-orm";
import { structuredPatch } from "diff";
import { db } from "@/db";
import { configBackups, devices } from "@/db/schema";
import { Page, PageHead, Panel } from "@/components/bits";
import { Button } from "@/components/interactive";
import { requireUser } from "@/lib/auth";
import { displayName } from "@/poller/inventory";
import { buttonStyle } from "@/ui/components";
import { color, font, gradient, mix, radius, s, space } from "@/ui/theme";
import { scrollArea } from "@/components/scroll";

type Params = { id: string; backupId: string };

export const metadata: Metadata = { title: "Saved configuration" };

const when = (d: Date) => d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

const code = { fontFamily: font.mono, fontSize: "0.82rem", lineHeight: 1.55, whiteSpace: "pre", margin: 0 } as const;

export default async function ConfigPage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<{ view?: string }> }) {
  await requireUser();
  const p = await params;
  const id = Number(p.id);
  const backupId = Number(p.backupId);
  if (!Number.isInteger(id) || !Number.isInteger(backupId)) notFound();
  const [d, b] = await Promise.all([
    db().select().from(devices).where(eq(devices.id, id)).limit(1).then((r) => r[0]),
    db().select().from(configBackups).where(and(eq(configBackups.id, backupId), eq(configBackups.deviceId, id))).limit(1).then((r) => r[0]),
  ]);
  if (!d || !b) notFound();
  // By id, not time: Postgres keeps microseconds that a JS Date drops, so a row would look newer than itself.
  const [prev, next] = await Promise.all([
    db().select().from(configBackups).where(and(eq(configBackups.deviceId, id), lt(configBackups.id, b.id))).orderBy(desc(configBackups.id)).limit(1).then((r) => r[0]),
    db().select({ id: configBackups.id }).from(configBackups).where(and(eq(configBackups.deviceId, id), gt(configBackups.id, b.id))).orderBy(asc(configBackups.id)).limit(1).then((r) => r[0]),
  ]);
  const name = displayName(d);
  const full = !prev || (await searchParams).view === "full";
  const patch = prev ? structuredPatch("before", "after", prev.content, b.content, "", "", { context: 3 }) : null;
  const base = `/devices/${id}/configs/${b.id}`;

  const tab = (active: boolean) => ({
    padding: "6px 14px",
    borderRadius: radius.pill,
    fontWeight: 650,
    fontSize: "0.88rem",
    textDecoration: "none",
    color: active ? color.accentStrong : color.muted,
    background: active ? color.accentSoft : "transparent",
  });

  return (
    <Page>
      <PageHead
        back={{ href: `/devices/${id}`, label: name }}
        title={`Configuration · ${when(b.at)}`}
        intro={
          <>
            {name} · {b.content.split("\n").length - 1} lines
            {prev ? ` · ${b.added} added and ${b.removed} removed since ${when(prev.at)}` : " · first saved version"}
          </>
        }
        actions={
          <>
            {prev ? <Button variant="secondary" href={`/devices/${id}/configs/${prev.id}`}>← Older</Button> : null}
            {next ? <Button variant="secondary" href={`/devices/${id}/configs/${next.id}`}>Newer →</Button> : null}
            <a href={`/api/devices/${id}/configs/${b.id}`} download style={buttonStyle("primary", { background: gradient.accent, borderColor: "transparent" })}>
              Download
            </a>
          </>
        }
      />
      <Panel
        title={full ? "Full configuration" : "Changes from the previous version"}
        actions={
          prev ? (
            <nav aria-label="View" style={s.row(4)}>
              <Link href={base} style={tab(!full)} aria-current={!full ? "page" : undefined}>
                Changes
              </Link>
              <Link href={`${base}?view=full`} style={tab(full)} aria-current={full ? "page" : undefined}>
                Full
              </Link>
            </nav>
          ) : null
        }
        pad={false}
      >
        <div style={{ overflowX: "auto", ...scrollArea, padding: "12px 0" }}>
          {full ? (
            <pre style={{ ...code, padding: "0 18px" }}>{b.content}</pre>
          ) : patch && patch.hunks.length ? (
            patch.hunks.map((h, i) => (
              <div key={i} style={{ marginBottom: space.sm }}>
                <div style={{ ...code, padding: "2px 18px", color: color.muted, background: color.sunken }}>
                  Lines {h.newStart}–{h.newStart + Math.max(0, h.newLines - 1)}
                </div>
                {h.lines.map((line, j) => {
                  const kind = line[0];
                  const bg = kind === "+" ? mix(color.ok, 14) : kind === "-" ? mix(color.bad, 14) : "transparent";
                  const fg = kind === "+" ? color.ok : kind === "-" ? color.bad : color.ink;
                  return (
                    <div key={j} style={{ ...code, background: bg, padding: "0 18px", display: "flex", gap: 12, minWidth: "max-content" }}>
                      <span aria-label={kind === "+" ? "added" : kind === "-" ? "removed" : undefined} style={{ color: fg, width: 10, flex: "none", fontWeight: 700 }}>
                        {kind === " " ? "" : kind === "-" ? "−" : kind}
                      </span>
                      <span style={{ color: kind === " " ? color.muted : color.ink }}>{line.slice(1) || " "}</span>
                    </div>
                  );
                })}
              </div>
            ))
          ) : (
            <p style={{ ...s.small, padding: "0 18px" }}>Only lines that change on their own (clocks, uptimes) differ from the previous version.</p>
          )}
        </div>
      </Panel>
    </Page>
  );
}
