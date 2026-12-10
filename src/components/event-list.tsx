import Link from "next/link";
import type { Event } from "@/db/schema";
import { timeAgo } from "@/lib/format";
import { tones } from "@/ui/notice";
import { Icon } from "@/ui/icon";
import { color, s, space } from "@/ui/theme";
import { Empty } from "./bits";

/** Event log rows: icon + tone carry the severity, the text says what happened. */
export function EventList({ events, now, showDevice = true }: { events: Event[]; now: number; showDevice?: boolean }) {
  if (!events.length) return <Empty title="No events yet" />;
  return (
    <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
      {events.map((e) => {
        const t = tones[e.severity];
        return (
          <li key={e.id} style={{ display: "flex", gap: space.sm + 4, padding: "10px 18px", borderBottom: `1px solid ${color.border}`, alignItems: "flex-start" }}>
            <span style={{ color: t.fg, flex: "none", marginTop: 2 }} aria-label={e.severity}>
              <Icon name={t.icon} size={18} />
            </span>
            <div style={{ ...s.stack(2), minWidth: 0, flex: 1 }}>
              <span style={{ fontSize: "0.92rem", overflowWrap: "anywhere" }}>
                {showDevice && e.deviceId ? (
                  <Link href={`/devices/${e.deviceId}`} style={{ color: color.text, textDecoration: "none" }}>
                    {e.message}
                  </Link>
                ) : (
                  e.message
                )}
              </span>
              <time dateTime={e.at.toISOString()} title={e.at.toLocaleString()} style={{ ...s.small, fontSize: "0.8rem" }}>
                {timeAgo(e.at, now)}
              </time>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
