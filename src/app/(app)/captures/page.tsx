import type { Metadata } from "next";
import Link from "next/link";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { captures } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Page, PageHead, Panel, Stat, TableWrap, mono, rowLink, td, th } from "@/components/bits";
import { Button } from "@/components/interactive";
import { requireUser } from "@/lib/auth";
import { snaplenLabel } from "@/lib/capture-options";
import { captureFiles, interfaceOptions, readAgentStatus, storageBudget, usageOf } from "@/lib/capture/store";
import { config } from "@/lib/config";
import { bytes, timeAgo } from "@/lib/format";
import { Badge } from "@/ui/components";
import { Notice } from "@/ui/notice";
import { color, s, space } from "@/ui/theme";
import { CaptureActions, CaptureForm } from "./capture-forms";
import { MirrorHelp } from "./mirror-help";

export const metadata: Metadata = { title: "Captures" };

export default async function CapturesPage() {
  await requireUser();
  const [rows, agent] = await Promise.all([db().select().from(captures).orderBy(asc(captures.name)), readAgentStatus()]);
  const now = Date.now();
  const usage = new Map(await Promise.all(rows.map(async (r) => [r.id, usageOf(await captureFiles(r.id), now)] as const)));
  const ifaces = interfaceOptions(agent.status);
  const budget = storageBudget(agent.status, config.capture.maxBytes);
  const used = [...usage.values()].reduce((n, u) => n + u.bytes, 0);
  const perDay = rows.filter((r) => r.enabled).reduce((n, r) => n + (usage.get(r.id)?.bytesPerDay ?? 0), 0);
  const fitDays = perDay > 0 ? budget / perDay : null;
  const recording = rows.filter((r) => r.enabled && agent.live && agent.status?.captures[r.id]?.running).length;

  return (
    <Page>
      <AutoRefresh seconds={15} />
      <PageHead
        title="Captures"
        intro="Record network traffic around the clock, look through it here the way Wireshark does, and download any stretch of it for Wireshark."
        actions={
          <Button href="/settings/capture" variant="ghost">
            Settings
          </Button>
        }
      />

      {!agent.live ? (
        <Notice tone="warn" title="The capture service isn't running">
          Captures are recorded by a separate service on the server, added in this version. Run the installer again from your PC (deploy\deploy.ps1) to add it, or check it on the server with{" "}
          <code>docker compose ps capture</code>. What was recorded before is still here to look through.
        </Notice>
      ) : null}

      <div style={s.grid(200, space.md)}>
        <Stat label="Recording" value={`${recording} of ${rows.length}`} tone={rows.length && recording < rows.filter((r) => r.enabled).length ? "bad" : "accent"} />
        <Stat label="Kept" value={bytes(used)} detail={`Limit ${bytes(config.capture.maxBytes)}, and 10% of the disk stays free`} />
        <Stat label="Growing by" value={perDay > 0 ? `${bytes(perDay)} a day` : "—"} detail={perDay > 0 ? "At the last day's rate" : "Measured after 15 minutes"} />
        <Stat
          label="Room for"
          value={fitDays === null ? `${config.capture.keepDays} days` : fitDays >= config.capture.keepDays ? `${config.capture.keepDays} days` : `${fitDays < 1 ? fitDays.toFixed(1) : Math.floor(fitDays)} days`}
          tone={fitDays !== null && fitDays < config.capture.keepDays ? "warn" : undefined}
          detail={fitDays !== null && fitDays < config.capture.keepDays ? `Not the ${config.capture.keepDays} days set: the oldest files go first` : `Keeps ${config.capture.keepDays} days, as set`}
        />
      </div>

      <Panel title="Captures" pad={false}>
        {rows.length ? (
          <TableWrap>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={th}>Name</th>
                  <th style={th}>Records</th>
                  <th style={th}>Status</th>
                  <th style={th}>Kept</th>
                  <th style={{ ...th, textAlign: "right" }}>
                    <span style={s.srOnly}>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const st = agent.status?.captures[r.id];
                  const u = usage.get(r.id)!;
                  const state = !r.enabled ? { tone: "neutral" as const, label: "Stopped" } : !agent.live ? { tone: "warn" as const, label: "Service not running" } : st?.error ? { tone: "bad" as const, label: "Failed" } : st?.running ? { tone: "ok" as const, label: "Recording" } : { tone: "accent" as const, label: "Starting" };
                  return (
                    <tr key={r.id}>
                      <td style={td}>
                        <Link href={`/captures/${r.id}`} style={rowLink}>
                          {r.name}
                        </Link>
                        <div style={{ color: color.muted, fontSize: "0.84rem" }}>
                          on <span style={mono}>{r.iface}</span>
                        </div>
                      </td>
                      <td style={{ ...td, color: color.text }}>
                        <div>{snaplenLabel(r.snaplen)}</div>
                        <div style={{ ...mono, color: color.muted, whiteSpace: "normal" }}>{r.filter || "all traffic"}</div>
                      </td>
                      <td style={td}>
                        <Badge tone={state.tone}>{state.label}</Badge>
                        {r.enabled && st?.error ? <div style={{ color: color.bad, fontSize: "0.84rem", marginTop: 4, maxWidth: 360 }}>{st.error.replace(/^dumpcap:\s*/, "")}</div> : null}
                        {r.enabled && st?.running && st.since ? <div style={{ color: color.muted, fontSize: "0.84rem", marginTop: 4 }}>since {timeAgo(st.since, now)}</div> : null}
                      </td>
                      <td style={{ ...td, color: color.text }}>
                        <div>{bytes(u.bytes)}</div>
                        <div style={{ color: color.muted, fontSize: "0.84rem" }}>{u.oldest ? `from ${timeAgo(u.oldest, now)}` : "nothing yet"}</div>
                      </td>
                      <td style={{ ...td, textAlign: "right" }}>
                        <CaptureActions capture={{ id: r.id, name: r.name, iface: r.iface, filter: r.filter, snaplen: r.snaplen, enabled: r.enabled }} interfaces={ifaces} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        ) : (
          <Empty title="No captures yet">Start one below. It keeps recording until you stop it, and keeps {config.capture.keepDays} days of traffic or less if the disk runs short.</Empty>
        )}
      </Panel>

      <Panel title="Start a capture">
        <CaptureForm interfaces={ifaces} />
      </Panel>

      <MirrorHelp />
    </Page>
  );
}
