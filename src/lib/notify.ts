/**
 * Sending notifications: email through the SMTP server in Settings → Notifications, and webhooks
 * (generic JSON, Microsoft Teams Workflows, Slack-compatible, Discord, or plain text for ntfy and the
 * like).
 * One call sends a batch of events as one message. The notify job (src/poller/notify.ts) decides
 * what goes in a batch.
 */
import nodemailer from "nodemailer";
import type { ChannelFormat, Event, EventSeverity, NotificationChannel } from "@/db/schema";
import { config } from "./config";
import { parseRecipients, SEVERITY_RANK as RANK } from "./notify-options";
import { decrypt } from "./settings-store";

const APP = "Slice Network Monitor";
/** Events listed in one message; the rest are counted, with a link to the event log. */
const MAX_LINES = 25;
const TIMEOUT_MS = 20_000;

export type NotifyEvent = Pick<Event, "id" | "at" | "deviceId" | "label" | "type" | "severity" | "message"> & Partial<Pick<Event, "detail" | "href">>;

/** Lines of an event's detail put in a message; the rest is a link away. */
const MAX_DETAIL_LINES = 40;
const detailLines = (e: NotifyEvent): string[] => {
  const lines = e.detail?.split("\n") ?? [];
  return lines.length > MAX_DETAIL_LINES ? [...lines.slice(0, MAX_DETAIL_LINES), `… ${lines.length - MAX_DETAIL_LINES} more lines`] : lines;
};

/* ------------------------------ Message text ------------------------------ */

const when = (d: Date) => d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const dot: Record<EventSeverity, string> = { bad: "🔴", warn: "🟠", ok: "🟢", info: "🔵" };
const hex: Record<EventSeverity, string> = { bad: "#c62828", warn: "#b26a00", ok: "#2e7d32", info: "#1565c0" };

/** The message, with the device name in front when the message doesn't already say it. */
function line(e: NotifyEvent): string {
  return e.label && !e.message.includes(e.label) ? `${e.label}: ${e.message}` : e.message;
}

/** Where an event links: the page it names (a configuration diff), else its device. */
const deviceUrl = (e: NotifyEvent) => (!config.portalUrl ? null : e.href ? `${config.portalUrl}${e.href}` : e.deviceId ? `${config.portalUrl}/devices/${e.deviceId}` : null);
const eventsUrl = () => (config.portalUrl ? `${config.portalUrl}/events` : null);

/** Subject or title: the worst event, and how many more there are. */
export function headline(events: NotifyEvent[]): string {
  const worst = [...events].sort((a, b) => RANK[b.severity] - RANK[a.severity] || a.id - b.id)[0]!;
  return events.length === 1 ? line(worst) : `${line(worst)} (+${events.length - 1} more)`;
}

function plainText(events: NotifyEvent[]): string {
  const shown = events.slice(0, MAX_LINES);
  const rows = shown.map((e) => [`${dot[e.severity]} ${when(e.at)}  ${line(e)}`, ...detailLines(e).map((l) => `     ${l}`), ...(deviceUrl(e) ? [`   ${deviceUrl(e)}`] : [])].join("\n"));
  if (events.length > shown.length) rows.push(`…and ${events.length - shown.length} more.`);
  if (eventsUrl()) rows.push("", `Event log: ${eventsUrl()}`);
  return rows.join("\n");
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** An event's detail as a code block, changed lines in green and red. */
function detailHtml(e: NotifyEvent): string {
  const lines = detailLines(e);
  if (!lines.length) return "";
  const tint = (l: string) => (l.startsWith("+ ") ? "#1b5e20" : l.startsWith("- ") ? "#b71c1c" : l.startsWith("@@") ? "#888" : "#1a1a1a");
  const body = lines.map((l) => `<span style="color:${tint(l)}">${esc(l)}</span>`).join("\n");
  return `<pre style="margin:8px 0 0;padding:8px 10px;background:#f4f5f7;border-radius:4px;font-family:Consolas,Menlo,monospace;font-size:12px;line-height:1.45;white-space:pre-wrap">${body}</pre>`;
}

function html(events: NotifyEvent[], title: string): string {
  const shown = events.slice(0, MAX_LINES);
  const rows = shown
    .map((e) => {
      const url = deviceUrl(e);
      const label = e.label ? (url ? `<a href="${esc(url)}" style="color:#1a1a1a;font-weight:600">${esc(e.label)}</a>` : `<strong>${esc(e.label)}</strong>`) : "";
      return `<tr>
<td style="padding:8px 10px;border-bottom:1px solid #e6e6e6;vertical-align:top"><span style="display:inline-block;width:10px;height:10px;border-radius:5px;background:${hex[e.severity]}"></span></td>
<td style="padding:8px 10px;border-bottom:1px solid #e6e6e6;vertical-align:top;white-space:nowrap;color:#666">${esc(when(e.at))}</td>
<td style="padding:8px 10px;border-bottom:1px solid #e6e6e6;vertical-align:top">${label}${label ? "<br>" : ""}${esc(e.message)}${detailHtml(e)}</td>
</tr>`;
    })
    .join("\n");
  const more = events.length > shown.length ? `<p style="color:#666">…and ${events.length - shown.length} more.</p>` : "";
  const link = eventsUrl() ? `<p><a href="${esc(eventsUrl()!)}" style="color:#1565c0">Open the event log</a></p>` : "";
  return `<!doctype html><html><body style="margin:0;padding:20px;font-family:Segoe UI,Arial,sans-serif;font-size:14px;color:#1a1a1a">
<h2 style="margin:0 0 14px;font-size:17px">${esc(title)}</h2>
<table style="border-collapse:collapse;width:100%;max-width:760px">${rows}</table>
${more}${link}
<p style="color:#888;font-size:12px;margin-top:20px">Sent by ${APP}. Change what you get under Settings → Notifications.</p>
</body></html>`;
}

/* ------------------------------ Email ------------------------------ */

function transport() {
  const c = config.smtp;
  if (!c.configured) throw new Error("Set the SMTP server and From address under Settings → Notifications first.");
  return nodemailer.createTransport({
    host: c.host,
    port: c.port,
    secure: c.security === "tls",
    ignoreTLS: c.security === "none",
    auth: c.user ? { user: c.user, pass: c.password } : undefined,
    tls: { rejectUnauthorized: c.verifyTls },
    connectionTimeout: TIMEOUT_MS,
    greetingTimeout: TIMEOUT_MS,
    socketTimeout: TIMEOUT_MS,
  });
}

/** Connects, says hello and signs in (if a username is set), without sending anything. */
export async function verifySmtp(): Promise<void> {
  const t = transport();
  try {
    await t.verify();
  } finally {
    t.close();
  }
}

async function sendEmail(to: string[], events: NotifyEvent[]): Promise<string> {
  const subject = headline(events);
  const t = transport();
  try {
    const info = await t.sendMail({
      from: config.smtp.from,
      to,
      subject: `[Network Monitor] ${subject}`,
      text: plainText(events),
      html: html(events, subject),
    });
    if (info.rejected?.length) throw new Error(`The server refused ${info.rejected.join(", ")}`);
    return `Emailed ${to.length} recipient${to.length === 1 ? "" : "s"}`;
  } finally {
    t.close();
  }
}

/* ------------------------------ Webhooks ------------------------------ */

/**
 * A Discord webhook message: the title as text, then one embed per event, colored by severity.
 * Discord refuses the whole message past its limits: 10 embeds, 4096 characters in a description,
 * 6000 across all embeds, 2000 in the text. Mentions are switched off, so a syslog line saying
 * @everyone doesn't ping the server.
 */
function discordMessage(events: NotifyEvent[], title: string) {
  const MAX_EMBEDS = 10;
  const color = (s: EventSeverity) => parseInt(hex[s].slice(1), 16);
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  // A ``` inside the detail would end the code block early.
  const fence = (lines: string[]) => "```diff\n" + lines.join("\n").replace(/```/g, "`​``") + "\n```";

  let budget = 5800;
  const embeds: object[] = [];
  const shown = events.slice(0, MAX_EMBEDS);
  // An even share each, so one long configuration diff doesn't crowd out the rest.
  const share = Math.floor(budget / shown.length);
  for (const e of shown) {
    const name = cut(e.label || APP, 256);
    const lines = detailLines(e);
    let description = lines.length ? `${e.message}\n${fence(lines)}` : e.message;
    const room = Math.min(4096, share - name.length, budget - name.length);
    if (room < 200) break;
    if (description.length > room) description = lines.length && room > e.message.length + 40 ? `${cut(description, room - 4)}\n\`\`\`` : cut(e.message, room);
    budget -= name.length + description.length;
    const url = deviceUrl(e);
    embeds.push({ title: name, description, color: color(e.severity), timestamp: e.at.toISOString(), ...(url ? { url } : {}) });
  }

  const more = events.length - embeds.length;
  const content = [`**${cut(title, 1800)}**`, more ? `…and ${more} more.` : null, eventsUrl() ? `[Open the event log](<${eventsUrl()}>)` : null].filter(Boolean).join("\n");
  return { content, embeds, allowed_mentions: { parse: [] } };
}

function webhookBody(format: ChannelFormat, events: NotifyEvent[]): { body: string; type: string; headers?: Record<string, string> } {
  const title = headline(events);
  const shown = events.slice(0, MAX_LINES);
  const more = events.length - shown.length;
  switch (format) {
    case "text":
      // HTTP headers are Latin-1: keep the title plain.
      return { body: plainText(events), type: "text/plain; charset=utf-8", headers: { Title: title.replace(/[^\x20-\x7e]/g, "?").slice(0, 200), Tags: events.some((e) => e.severity === "bad") ? "rotating_light" : "information_source" } };
    case "slack": {
      const link = (e: NotifyEvent) => (deviceUrl(e) && e.label ? `<${deviceUrl(e)}|${e.label}>` : e.label);
      const rows = shown.map((e) => {
        const head = `${dot[e.severity]} ${when(e.at)} · *${link(e) || "Network Monitor"}*: ${e.message}`;
        const lines = detailLines(e);
        // Slack escapes: &, < and > are control characters in its markup.
        return lines.length ? `${head}\n\`\`\`${lines.join("\n").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}\`\`\`` : head;
      });
      if (more) rows.push(`…and ${more} more.`);
      if (eventsUrl()) rows.push(`<${eventsUrl()}|Open the event log>`);
      return { body: JSON.stringify({ text: `*${title}*\n${rows.join("\n")}` }), type: "application/json" };
    }
    case "discord":
      return { body: JSON.stringify(discordMessage(events, title)), type: "application/json" };
    case "teams": {
      const colorOf: Record<EventSeverity, string> = { bad: "Attention", warn: "Warning", ok: "Good", info: "Accent" };
      const card = {
        $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
        type: "AdaptiveCard",
        version: "1.4",
        msteams: { width: "Full" },
        body: [
          { type: "TextBlock", text: title, weight: "Bolder", size: "Medium", wrap: true },
          ...shown.map((e) => ({
            type: "Container",
            spacing: "Small",
            items: [
              { type: "TextBlock", text: `${e.label || "Network Monitor"} · ${when(e.at)}`, weight: "Bolder", color: colorOf[e.severity], wrap: true, spacing: "None" },
              { type: "TextBlock", text: e.message, wrap: true, spacing: "None" },
              // One block per line: Teams' text blocks collapse single newlines.
              ...detailLines(e).map((l, i) => ({
                type: "TextBlock",
                text: l,
                fontType: "Monospace",
                size: "Small",
                wrap: true,
                spacing: i === 0 ? "Small" : "None",
                color: l.startsWith("+ ") ? "Good" : l.startsWith("- ") ? "Attention" : "Default",
                isSubtle: l.startsWith("@@"),
              })),
            ],
            ...(deviceUrl(e) ? { selectAction: { type: "Action.OpenUrl", url: deviceUrl(e) } } : {}),
          })),
          ...(more ? [{ type: "TextBlock", text: `…and ${more} more.`, isSubtle: true, wrap: true }] : []),
        ],
        actions: eventsUrl() ? [{ type: "Action.OpenUrl", title: "Open the event log", url: eventsUrl() }] : [],
      };
      return { body: JSON.stringify({ type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content: card }] }), type: "application/json" };
    }
    default:
      return {
        body: JSON.stringify({
          source: "network-monitor",
          title,
          count: events.length,
          url: eventsUrl(),
          events: events.map((e) => ({ id: e.id, at: e.at.toISOString(), type: e.type, severity: e.severity, label: e.label, message: e.message, detail: e.detail ?? null, deviceId: e.deviceId, url: deviceUrl(e) })),
        }),
        type: "application/json",
      };
  }
}

async function sendWebhook(url: string, format: ChannelFormat, events: NotifyEvent[]): Promise<string> {
  const { body, type, headers } = webhookBody(format, events);
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers: { "Content-Type": type, "User-Agent": "network-monitor", ...headers }, body, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "follow" });
  } catch (err) {
    const e = err as Error & { cause?: { code?: string; message?: string } };
    if (e.name === "TimeoutError") throw new Error(`No answer from ${new URL(url).host} within ${TIMEOUT_MS / 1000} seconds`);
    throw new Error(`Couldn't reach ${new URL(url).host}: ${e.cause?.code ?? e.cause?.message ?? e.message}`);
  }
  if (!res.ok) {
    const text = (await res.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 200);
    throw new Error(`${new URL(url).host} answered ${res.status} ${res.statusText}${text ? `: ${text}` : ""}`);
  }
  return `Posted to ${new URL(url).host}`;
}

/** The webhook URL of a channel, decrypted. */
export function channelUrl(ch: Pick<NotificationChannel, "url">): string {
  if (!ch.url) throw new Error("No webhook URL saved.");
  try {
    return decrypt(ch.url);
  } catch {
    throw new Error("The saved webhook URL can't be read (this server's session secret changed). Enter it again.");
  }
}

/** Where a channel sends to, for the portal: addresses, or the webhook's host (the path can hold a secret). */
export function channelTarget(ch: Pick<NotificationChannel, "kind" | "recipients" | "url">): string {
  if (ch.kind === "email") return parseRecipients(ch.recipients).join(", ");
  try {
    const u = new URL(channelUrl(ch));
    return `${u.protocol}//${u.host}/…`;
  } catch (err) {
    return (err as Error).message;
  }
}

/** Sends one message with these events. Throws with a readable reason when it fails. */
export async function deliver(ch: NotificationChannel, events: NotifyEvent[]): Promise<string> {
  if (!events.length) return "Nothing to send";
  if (ch.kind === "email") {
    const to = parseRecipients(ch.recipients);
    if (!to.length) throw new Error("No email addresses saved.");
    return sendEmail(to, events);
  }
  return sendWebhook(channelUrl(ch), ch.format, events);
}

/** A sample batch for "Send test". */
export function testEvents(ch: Pick<NotificationChannel, "name">): NotifyEvent[] {
  return [
    {
      id: 0,
      at: new Date(),
      deviceId: null,
      label: "Test",
      type: "changed",
      severity: "info",
      message: `Test notification for "${ch.name}". If you can read this, it works.`,
    },
  ];
}
