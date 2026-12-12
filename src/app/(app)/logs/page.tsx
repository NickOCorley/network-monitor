import type { Metadata } from "next";
import Link from "next/link";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Page, PageHead, Panel } from "@/components/bits";
import { Button } from "@/components/interactive";
import { LogSetup, LogTable } from "@/components/log-table";
import { requireUser } from "@/lib/auth";
import { loadLogs, receiverStatus, serverAddress, type LogFilter } from "@/lib/logs";
import { isIPv4 } from "@/lib/net";
import { displayName } from "@/poller/inventory";
import { Input } from "@/ui/form";
import { Notice } from "@/ui/notice";
import { Select } from "@/ui/select";
import { color, s, space } from "@/ui/theme";

export const metadata: Metadata = { title: "Logs" };

type Search = { device?: string; source?: string; level?: string; kind?: string; q?: string; before?: string };
const PAGE = 200;

export default async function LogsPage({ searchParams }: { searchParams: Promise<Search> }) {
  await requireUser();
  const sp = await searchParams;
  const f: LogFilter = {};
  if (sp.device && Number.isInteger(Number(sp.device))) f.device = Number(sp.device);
  if (sp.source && isIPv4(sp.source)) f.source = sp.source;
  if (sp.level && /^[0-7]$/.test(sp.level)) f.level = Number(sp.level);
  if (sp.kind === "syslog" || sp.kind === "trap") f.kind = sp.kind;
  if (sp.q?.trim()) f.q = sp.q.trim().slice(0, 200);
  if (sp.before && Number.isInteger(Number(sp.before))) f.before = Number(sp.before);

  const [rows, status, address, device] = await Promise.all([
    loadLogs(f, PAGE),
    receiverStatus(),
    serverAddress(),
    f.device !== undefined ? db().select().from(devices).where(eq(devices.id, f.device)).then((r) => r[0] ?? null) : Promise.resolve(null),
  ]);
  const filtered = Boolean(f.device !== undefined || f.source || f.level !== undefined || f.kind || f.q);
  const keep = (extra: Record<string, string>) => {
    const p = new URLSearchParams();
    for (const k of ["device", "source", "level", "kind", "q"] as const) if (sp[k]) p.set(k, sp[k]!);
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    return `/logs?${p}`;
  };
  const from = device ? displayName(device) : f.source;

  return (
    <Page>
      {f.before ? null : <AutoRefresh seconds={30} />}
      <PageHead
        title={from ? `Logs from ${from}` : "Logs"}
        back={from ? { href: "/logs", label: "All logs" } : undefined}
        intro="Syslog messages and SNMP traps devices send to this server, newest first."
        actions={
          <div style={s.row(space.sm)}>
            {device ? (
              <Button href={`/devices/${device.id}`} variant="secondary">
                Device page
              </Button>
            ) : null}
            <Button href="/settings/logs" variant="ghost">
              Settings
            </Button>
          </div>
        }
      />

      {status && !status.ok ? <Notice tone="bad">The receiver has a problem: {status.message}</Notice> : null}
      {status?.ok && status.message.startsWith("Off") ? (
        <Notice tone="info">
          Receiving is off. Turn it on in{" "}
          <Link href="/settings/logs" style={{ color: color.link }}>
            Settings → Syslog and traps
          </Link>
          .
        </Notice>
      ) : null}

      <form method="get" role="search" style={{ display: "flex", flexWrap: "wrap", gap: space.sm, alignItems: "center" }}>
        {f.device !== undefined ? <input type="hidden" name="device" value={f.device} /> : null}
        {f.source ? <input type="hidden" name="source" value={f.source} /> : null}
        <div style={{ flex: "2 1 260px" }}>
          <Input name="q" type="search" defaultValue={f.q ?? ""} placeholder="Search messages, programs, addresses…" aria-label="Search logs" />
        </div>
        <div style={{ flex: "1 1 170px" }}>
          <Select
            name="level"
            label="Level"
            defaultValue={sp.level ?? ""}
            placeholder="Any level"
            submitOnChange
            options={[
              { value: "2", label: "Critical and worse" },
              { value: "3", label: "Errors and worse" },
              { value: "4", label: "Warnings and worse" },
              { value: "5", label: "Notices and worse" },
              { value: "6", label: "Everything but debug" },
            ]}
          />
        </div>
        <div style={{ flex: "1 1 140px" }}>
          <Select name="kind" label="Kind" defaultValue={sp.kind ?? ""} placeholder="Syslog and traps" submitOnChange options={[{ value: "syslog", label: "Syslog only" }, { value: "trap", label: "Traps only" }]} />
        </div>
        {filtered ? (
          <Button href="/logs" variant="ghost" style={{ flex: "none" }}>
            Clear filters
          </Button>
        ) : null}
      </form>

      <Panel pad={false}>
        {rows.length ? (
          <>
            <LogTable rows={rows} showFrom={f.device === undefined} />
            {rows.length === PAGE ? (
              <div style={{ padding: "12px 18px" }}>
                <Link href={keep({ before: String(rows.at(-1)!.id) })} style={{ color: color.link, fontWeight: 650 }}>
                  Older messages →
                </Link>
              </div>
            ) : null}
          </>
        ) : filtered || f.before ? (
          <Empty title="No messages match">Try a lower level or a different search.</Empty>
        ) : (
          <div style={{ padding: 18 }}>
            <Empty title="Nothing received yet">Point your devices at this server and their messages appear here.</Empty>
            <LogSetup address={address} />
          </div>
        )}
      </Panel>
    </Page>
  );
}
