/** Syslog message parsing (RFC 5424, RFC 3164 and the common variations devices send). Pure. */

export type ParsedSyslog = { facility: number | null; severity: number; host: string | null; app: string | null; message: string };

export const SEVERITY_NAMES = ["Emergency", "Alert", "Critical", "Error", "Warning", "Notice", "Info", "Debug"] as const;

const MONTHS = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
/** "Mar  1 00:01:02", "*Mar 1 00:01:02.123 UTC:", "Dec 11 2026 12:00:00". */
const BSD_TIME = new RegExp(`^[*.]?(?:${MONTHS}) +\\d{1,2}(?: \\d{4})? \\d{1,2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?: \\d{4})?(?: [A-Z]{2,5})?:?(?:\\s+|$)`);
const ISO_TIME = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?:?\s+/;
/** "sshd[123]: ", "%LINK-3-UPDOWN: ", "hostapd: ". */
const TAG = /^([\w./%-]{1,64})(?:\[[\w.-]{1,32}\])?:(?:\s+|$)/;
/** Tabs stay; other control characters (and the NULs some devices pad with) go. */
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000a-\u001f\u007f]+/g, " ").trim();
const dash = (s: string | undefined) => (!s || s === "-" ? null : s.slice(0, 120));

export function parseSyslog(raw: string): ParsedSyslog {
  let text = raw.replace(/^\uFEFF/, "").replace(/[\r\n\0]+$/, "").slice(0, 8192);
  let facility: number | null = null;
  // No priority: RFC 3164 says treat it as user.notice.
  let severity = 5;
  const pri = /^<(\d{1,3})>/.exec(text);
  if (pri && Number(pri[1]) <= 191) {
    facility = Number(pri[1]) >> 3;
    severity = Number(pri[1]) & 7;
    text = text.slice(pri[0].length);
  }

  // RFC 5424: VERSION TIMESTAMP HOSTNAME APP-NAME PROCID MSGID STRUCTURED-DATA MSG
  const v5424 = /^1 (\S+) (\S+) (\S+) (\S+) (\S+) (-|(?:\[(?:[^\]\\]|\\.)*\])+)(?: (.*))?$/s.exec(text);
  if (v5424) {
    const message = clean((v5424[7] ?? "").replace(/^\uFEFF/, "")) || clean(v5424[6] === "-" ? "" : v5424[6]!);
    return { facility, severity, host: dash(v5424[2]), app: dash(v5424[3]), message: message.slice(0, 2000) };
  }

  let host: string | null = null;
  let app: string | null = null;
  // Cisco: a sequence number first ("1234: "), sometimes the host next ("sw1: *Mar 1 …").
  text = text.replace(/^\d{1,10}: /, "");
  const ciscoHost = new RegExp(`^([\\w.-]{1,64}): (?=[*.]?(?:${MONTHS}) )`).exec(text);
  if (ciscoHost) {
    host = ciscoHost[1]!;
    text = text.slice(ciscoHost[0].length);
  }
  const time = BSD_TIME.exec(text) ?? ISO_TIME.exec(text);
  if (time) {
    text = text.slice(time[0].length);
    // RFC 3164: the host comes after the time, then the tag. A token ending in ":" is the tag instead.
    const h = /^([^\s:]{1,128}) (?=\S)/.exec(text);
    if (!host && h && !TAG.test(text)) {
      host = h[1]!;
      text = text.slice(h[0].length);
    }
    // UniFi: "U7PG2,f09fc2aabbcc,v6.5.62: hostapd: …" (model, MAC and version where the host goes).
    const unifi = /^([\w.-]{1,64}),[0-9a-f]{12},[^\s:]*: (?=\S)/i.exec(text);
    if (!host && unifi) {
      host = unifi[1]!;
      text = text.slice(unifi[0].length);
    }
  }
  const tag = TAG.exec(text);
  if (tag && !/^\d+$/.test(tag[1]!)) {
    app = tag[1]!;
    text = text.slice(tag[0].length);
  }
  const message = clean(text) || clean(raw);
  return { facility, severity, host: host?.slice(0, 120) ?? null, app, message: message.slice(0, 2000) };
}
