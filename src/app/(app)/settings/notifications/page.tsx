import type { Metadata } from "next";
import { asc } from "drizzle-orm";
import { db } from "@/db";
import { notificationChannels } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Panel, TableWrap, td, th } from "@/components/bits";
import { HoverRow } from "@/components/interactive";
import { config } from "@/lib/config";
import { timeAgo } from "@/lib/format";
import { channelTarget } from "@/lib/notify";
import { channelSummary, FORMAT_OPTIONS } from "@/lib/notify-options";
import { Badge } from "@/ui/components";
import { Notice } from "@/ui/notice";
import { color, s, space } from "@/ui/theme";
import { fieldStates, JobsTable, SectionForm } from "../shared";
import { ChannelActions, EmailServerProvider, NotificationToolbar, type ChannelView } from "./notification-forms";

export const metadata: Metadata = { title: "Notifications · Settings" };

export default async function NotificationsPage() {
  const rows = await db().select().from(notificationChannels).orderBy(asc(notificationChannels.id));
  const now = Date.now();
  const needsSmtp = rows.some((r) => r.kind === "email") && !config.smtp.configured;
  const smtp = config.smtp;
  const email = {
    configured: smtp.configured,
    summary: smtp.configured ? `${smtp.host}:${smtp.port}, from ${smtp.from}` : "",
    fields: fieldStates("notify"),
  };

  return (
    <EmailServerProvider value={email}>
      <AutoRefresh seconds={30} />
      <Panel title="Where notifications go" pad={false} actions={<NotificationToolbar />}>
        <div style={{ padding: "14px 18px 0", ...s.stack(space.sm) }}>
          <p style={s.small}>
            Each destination gets the events it asks for from the event log, as one message per burst. New destinations start with what happens from now on. A failed send is retried, with anything that
            happened meanwhile, from 1 minute up to every 15 minutes.
          </p>
          {email.configured ? <p style={{ ...s.small, fontSize: "0.85rem" }}>Email goes through {email.summary}.</p> : null}
          {needsSmtp ? <Notice tone="warn">Email destinations can&apos;t send until the email server is set up. Open Email server above.</Notice> : null}
        </div>
        {rows.length === 0 ? (
          <Empty title="No destinations yet">Use Add destination to send outages to an email list, Teams, Slack, Discord or any webhook, without watching the portal.</Empty>
        ) : (
          <div style={{ paddingTop: 14 }}>
            <TableWrap>
              <thead>
                <tr>
                  <th style={th}>Destination</th>
                  <th style={th}>Sends</th>
                  <th style={th}>Status</th>
                  <th style={th}>
                    <span style={s.srOnly}>Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const view: ChannelView = {
                    id: r.id,
                    name: r.name,
                    kind: r.kind,
                    recipients: r.recipients,
                    target: channelTarget(r),
                    format: r.format,
                    types: r.types,
                    minSeverity: r.minSeverity,
                    groupSec: r.groupSec,
                    kindMode: r.kindMode,
                    deviceKinds: r.deviceKinds,
                    tagMode: r.tagMode,
                    tags: r.tags,
                    enabled: r.enabled,
                  };
                  return (
                    <HoverRow key={r.id}>
                      <td style={{ ...td, minWidth: 200 }}>
                        <strong style={{ color: color.ink }}>{r.name}</strong>
                        <div style={{ ...s.small, fontSize: "0.8rem", overflowWrap: "anywhere" }}>
                          {r.kind === "email" ? `Email to ${view.target}` : `${FORMAT_OPTIONS.find((f) => f.value === r.format)?.label ?? "Webhook"} · ${view.target}`}
                        </div>
                      </td>
                      <td style={{ ...td, minWidth: 200, fontSize: "0.88rem" }}>{channelSummary(r)}</td>
                      <td style={{ ...td, minWidth: 180 }}>
                        {!r.enabled ? (
                          <Badge>Paused</Badge>
                        ) : r.lastOk === false ? (
                          <>
                            <Badge tone="bad">Failing</Badge>
                            <div style={{ fontSize: "0.82rem", marginTop: 4, color: color.bad, overflowWrap: "anywhere" }}>{r.lastError}</div>
                            <div style={{ ...s.small, fontSize: "0.78rem" }}>
                              {r.failures} attempt{r.failures === 1 ? "" : "s"}, last {timeAgo(r.lastAttemptAt, now)}
                            </div>
                          </>
                        ) : (
                          <>
                            <Badge tone="ok">Active</Badge>
                            <div style={{ ...s.small, fontSize: "0.8rem", marginTop: 4 }}>{r.lastSentAt ? `Last sent ${timeAgo(r.lastSentAt, now)}` : "Nothing sent yet"}</div>
                          </>
                        )}
                      </td>
                      <td style={{ ...td, textAlign: "right" }}>
                        <ChannelActions channel={view} />
                      </td>
                    </HoverRow>
                  );
                })}
              </tbody>
            </TableWrap>
          </div>
        )}
      </Panel>

      <SectionForm section="links" />

      <JobsTable names={["notify"]} title="Sending" />
    </EmailServerProvider>
  );
}
