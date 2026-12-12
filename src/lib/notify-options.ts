/** Choices for notification channels. Pure data: imported by the portal's client forms too. */
import type { ChannelFormat, DeviceKind, EventSeverity, EventType } from "@/db/schema";
import { kindLabels } from "./format";
import { hasTag } from "./tags";

/** The event types a channel can pick, in the order the portal lists them. */
export const CHANNEL_TYPES: { value: EventType; label: string; hint: string }[] = [
  { value: "down", label: "Went down", hint: "A device or the internet connection stopped responding." },
  { value: "up", label: "Back up", hint: "It's responding again, with how long it was out." },
  { value: "health", label: "Health", hint: "Disks, RAID, volumes, fans and temperature changing state." },
  { value: "interface", label: "Interfaces", hint: "Watched ports going down, flapping, slowing down, busy, or with errors." },
  { value: "service", label: "Service checks", hint: "A web page, port, DNS server or domain controller stopping or starting to work." },
  { value: "address", label: "IP conflicts", hint: "Two devices answering for the same IP address, and when that's resolved." },
  { value: "certificate", label: "Certificates", hint: "TLS certificates 30, 14 and 7 days before they expire, when they expire, and when they're renewed." },
  { value: "log", label: "Syslog and traps", hint: "Messages devices send at or above the level set in Settings → Syslog and traps, and restart traps." },
  { value: "changed", label: "Changes", hint: "Configuration changes, restarts, MAC and IP changes, failed backups, public IP changes." },
  { value: "job", label: "Background jobs", hint: "A sync or poll starting to fail, and working again." },
  { value: "new", label: "New devices", hint: "Something new answered on a subnet. Busy while subnets are first scanned." },
  { value: "access", label: "Access", hint: "Sign-in account changes and SSH sessions opened from the portal." },
];
export const CHANNEL_TYPE_VALUES = CHANNEL_TYPES.map((t) => t.value);

export const SEVERITY_OPTIONS = [
  { value: "info", label: "Everything, recoveries included" },
  { value: "warn", label: "Problems only" },
  { value: "bad", label: "Serious problems only (down, failed)" },
] as const;

export const GROUP_OPTIONS = [
  { value: "0", label: "Send right away" },
  { value: "60", label: "Group for 1 minute" },
  { value: "300", label: "Group for 5 minutes" },
  { value: "900", label: "Group for 15 minutes" },
  { value: "3600", label: "Hourly digest" },
] as const;

export const FORMAT_OPTIONS: { value: ChannelFormat; label: string; hint: string }[] = [
  { value: "teams", label: "Microsoft Teams", hint: "A Teams Workflows URL: in the channel, … → Workflows → “Post to a channel when a webhook request is received”." },
  { value: "slack", label: "Slack-compatible", hint: "Slack incoming webhooks, Mattermost and Rocket.Chat." },
  { value: "discord", label: "Discord", hint: "A Discord webhook URL: Server Settings → Integrations → Webhooks → New Webhook → Copy Webhook URL." },
  { value: "text", label: "Plain text", hint: "The message as the request body, with a Title header: ntfy topics (https://ntfy.example.com/netmon) and similar." },
  { value: "json", label: "JSON", hint: "Every event with its fields, for your own scripts, Home Assistant, n8n or Power Automate." },
];

export const SEVERITY_RANK: Record<EventSeverity, number> = { info: 0, ok: 0, warn: 1, bad: 2 };

export type KindMode = "all" | "only" | "except";

export const KIND_MODE_OPTIONS: { value: KindMode; label: string }[] = [
  { value: "all", label: "All devices" },
  { value: "except", label: "All except these types" },
  { value: "only", label: "Only these types" },
];

export const TAG_MODE_OPTIONS: { value: KindMode; label: string }[] = [
  { value: "all", label: "Any tags" },
  { value: "only", label: "Only devices with these tags" },
  { value: "except", label: "Not devices with these tags" },
];

type ChannelFilter = { types: EventType[]; minSeverity: "info" | "warn" | "bad"; kindMode: KindMode; deviceKinds: DeviceKind[]; tagMode: KindMode; tags: string[] };

/**
 * Whether a channel wants an event. `kind` is the type of the device the event is about, as it is
 * now; null for events about no device (the internet connection, jobs, settings), which the
 * device type filter always lets through. `tags` likewise: the device's tags now, null for no device.
 * A device passes "only" when it has any of the channel's tags, and fails "except" the same way.
 */
export function wants(ch: ChannelFilter, e: { type: EventType; severity: EventSeverity; kind: DeviceKind | null; tags: string[] | null }): boolean {
  if (!ch.types.includes(e.type) || SEVERITY_RANK[e.severity] < SEVERITY_RANK[ch.minSeverity]) return false;
  if (e.kind !== null && ch.kindMode !== "all" && ch.deviceKinds.includes(e.kind) !== (ch.kindMode === "only")) return false;
  if (e.tags !== null && ch.tagMode !== "all" && ch.tags.length && ch.tags.some((t) => hasTag(e.tags!, t)) !== (ch.tagMode === "only")) return false;
  return true;
}

/** Whether a URL is a Discord webhook, which takes only its own JSON (or Slack's, at …/slack). */
export function isDiscordWebhook(url: string): boolean {
  try {
    const u = new URL(url);
    return /(^|\.)(discord|discordapp)\.com$/i.test(u.hostname) && u.pathname.startsWith("/api/webhooks/");
  } catch {
    return false;
  }
}

/** Email addresses from a comma, semicolon or space separated list. */
export function parseRecipients(text: string): string[] {
  return text
    .split(/[,;\s]+/)
    .map((a) => a.trim())
    .filter(Boolean);
}

export const EMAIL_RE = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;

/** What a channel sends, in a few words, for the list of destinations. */
export function channelSummary(ch: ChannelFilter & { groupSec: number }): string {
  const types = CHANNEL_TYPES.filter((t) => ch.types.includes(t.value)).map((t) => t.label.toLowerCase());
  const which = ch.minSeverity === "bad" ? " (serious only)" : ch.minSeverity === "warn" ? " (problems only)" : "";
  const when = GROUP_OPTIONS.find((g) => Number(g.value) === ch.groupSec)?.label ?? "";
  const kinds = ch.deviceKinds.map((k) => kindLabels[k]?.toLowerCase() ?? k).join(", ");
  const devices = ch.kindMode === "all" || !kinds ? "" : ch.kindMode === "only" ? ` Only ${kinds}.` : ` Not ${kinds}.`;
  const tags = ch.tagMode === "all" || !ch.tags.length ? "" : ` ${ch.tagMode === "only" ? "Only" : "Not"} tagged ${ch.tags.join(" or ")}.`;
  return `${types.join(", ")}${which}.${devices}${tags} ${when}.`;
}
