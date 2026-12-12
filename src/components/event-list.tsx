import type { Event } from "@/db/schema";
import { timeAgo } from "@/lib/format";
import { tones } from "@/ui/notice";
import { Icon } from "@/ui/icon";
import Link from "next/link";
import { color, font, mix, s } from "@/ui/theme";
import { Empty } from "./bits";
import { RowLink } from "./interactive";
import { scrollArea } from "./scroll";

const typeLabel: Record<Event["type"], string> = { down: "Went down", up: "Back up", new: "New device", changed: "Changed", job: "Job", access: "Access", health: "Health", interface: "Interface", service: "Service", certificate: "Certificate", address: "IP address", log: "Syslog / trap" };

/** The stored message minus what the row already shows (the device name and the event type). */
function detail(e: Event): string {
  const found = /^New device found by (.+?): (\S+)(?: \((.+)\))?$/.exec(e.message);
  if (found) return [`Found by ${found[1]}`, found[2] !== e.label ? found[2] : null, found[3] && found[3].split(".")[0] !== e.label ? found[3] : null].filter(Boolean).join(" · ");
  return e.message;
}

/** Day heading for grouped lists, in the portal's time zone (Settings → Checks and history). */
export function dayLabel(d: Date, now: number): string {
  const day = (t: number) => new Date(t).toDateString();
  if (day(d.getTime()) === day(now)) return "Today";
  if (day(d.getTime()) === day(now - 86_400_000)) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

/** Event log rows: a tinted icon and a type tag carry the kind of event, the text says what happened. */
export function EventList({ events, now, showDevice = true, groupByDay = false }: { events: Event[]; now: number; showDevice?: boolean; groupByDay?: boolean }) {
  if (!events.length) return <Empty title="No events yet" />;
  let lastDay = "";
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
      {events.map((e) => {
        const t = tones[e.severity];
        const day = groupByDay ? dayLabel(e.at, now) : "";
        const heading = groupByDay && day !== lastDay ? day : null;
        lastDay = day;
        return (
          <li key={e.id}>
            {heading ? (
              <div style={{ ...s.eyebrow, color: color.muted, fontSize: "0.72rem", padding: "14px 18px 6px", background: color.subtle, borderBottom: `1px solid ${color.border}` }}>{heading}</div>
            ) : null}
            <div style={{ display: "flex", gap: 12, padding: "10px 18px", borderBottom: `1px solid ${color.border}`, alignItems: "center" }}>
              <span aria-hidden="true" style={{ display: "grid", placeItems: "center", width: 30, height: 30, flex: "none", borderRadius: "50%", background: mix(t.fg, 12), color: t.fg }}>
                <Icon name={t.icon} size={16} />
              </span>
              <div style={{ ...s.stack(1), minWidth: 0, flex: 1 }}>
                <span style={{ display: "flex", flexWrap: "wrap", alignItems: "baseline", gap: "2px 8px", fontSize: "0.92rem" }}>
                  {showDevice && e.deviceId ? (
                    <RowLink href={`/devices/${e.deviceId}`}>{e.label || "Device"}</RowLink>
                  ) : (
                    <strong style={{ color: color.ink }}>{e.label || typeLabel[e.type]}</strong>
                  )}
                  <span style={{ fontSize: "0.75rem", fontWeight: 650, color: t.fg }}>{typeLabel[e.type]}</span>
                </span>
                <span style={{ ...s.small, fontSize: "0.84rem", overflowWrap: "anywhere" }}>
                  {detail(e)}
                  {e.href ? (
                    <>
                      {" "}
                      <Link href={e.href} style={{ color: color.accentStrong, fontWeight: 600, whiteSpace: "nowrap" }}>
                        View
                      </Link>
                    </>
                  ) : null}
                </span>
                {e.detail ? (
                  <details style={{ fontSize: "0.82rem" }}>
                    <summary style={{ cursor: "pointer", color: color.muted, width: "fit-content" }}>Details</summary>
                    <pre
                      style={{
                        margin: "6px 0 2px",
                        padding: "8px 10px",
                        background: color.sunken,
                        borderRadius: 6,
                        fontFamily: font.mono,
                        fontSize: "0.78rem",
                        lineHeight: 1.5,
                        whiteSpace: "pre-wrap",
                        overflowWrap: "anywhere",
                        maxHeight: 320,
                        overflowY: "auto",
                        ...scrollArea,
                      }}
                    >
                      {e.detail.split("\n").map((l, i) => (
                        <span key={i} style={{ display: "block", color: l.startsWith("+ ") ? color.ok : l.startsWith("- ") ? color.bad : l.startsWith("@@") ? color.muted : color.text }}>
                          {l}
                        </span>
                      ))}
                    </pre>
                  </details>
                ) : null}
              </div>
              <time dateTime={e.at.toISOString()} title={e.at.toLocaleString()} style={{ ...s.small, fontSize: "0.8rem", flex: "none", whiteSpace: "nowrap", alignSelf: "flex-start", paddingTop: 2 }}>
                {timeAgo(e.at, now)}
              </time>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
