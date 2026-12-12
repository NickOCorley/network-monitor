import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Page, PageHead, Stat } from "@/components/bits";
import { requireUser } from "@/lib/auth";
import { DEFAULT_SPAN, SPAN_OPTIONS, snaplenLabel } from "@/lib/capture-options";
import { captureById } from "@/lib/capture/request";
import { captureFiles, interfaceOptions, readAgentStatus, storageBudget, usageOf, type CaptureFile } from "@/lib/capture/store";
import { config } from "@/lib/config";
import { bytes, timeAgo } from "@/lib/format";
import { serverTimeZone } from "@/lib/settings-store";
import { Notice } from "@/ui/notice";
import { color, font, s, space } from "@/ui/theme";
import { CaptureActions } from "../capture-forms";
import { Explorer, type Tab } from "./explorer";

type Params = { id: string };
type Search = { end?: string; span?: string; filter?: string; tab?: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const cap = await captureById((await params).id);
  return { title: cap ? `${cap.name} · Captures` : "Captures" };
}

const BINS = 240;

/** Bytes recorded per slice of the kept range, spreading each file over the time it covers. */
function timeline(files: CaptureFile[], now: number) {
  if (!files.length) return null;
  const start = files[0]!.start.getTime();
  const end = Math.max(now, ...files.map((f) => f.end.getTime()));
  const width = Math.max(1, end - start) / BINS;
  const bins = new Array<number>(BINS).fill(0);
  for (const f of files) {
    const a = f.start.getTime();
    const b = Math.max(a + 1, f.end.getTime());
    for (let i = Math.max(0, Math.floor((a - start) / width)); i < BINS && start + i * width < b; i++) {
      const lo = Math.max(a, start + i * width);
      const hi = Math.min(b, start + (i + 1) * width);
      if (hi > lo) bins[i]! += (f.size * (hi - lo)) / (b - a);
    }
  }
  return { start, end, bins: bins.map(Math.round) };
}

export default async function CapturePage({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<Search> }) {
  await requireUser();
  const [cap, sp] = await Promise.all([captureById((await params).id), searchParams]);
  if (!cap) notFound();
  const [files, agent] = await Promise.all([captureFiles(cap.id), readAgentStatus()]);
  const now = Date.now();
  const u = usageOf(files, now);
  const st = agent.status?.captures[cap.id];
  const budget = storageBudget(agent.status, config.capture.maxBytes);
  const fitDays = u.bytesPerDay ? budget / u.bytesPerDay : null;

  const span = SPAN_OPTIONS.some((o) => Number(o.value) === Number(sp.span)) ? Number(sp.span) : DEFAULT_SPAN;
  const end = sp.end && Number.isFinite(Number(sp.end)) && Number(sp.end) < now ? Number(sp.end) : null;
  const tab: Tab = sp.tab === "stats" || sp.tab === "files" ? sp.tab : "packets";
  const view = { id: cap.id, name: cap.name, iface: cap.iface, filter: cap.filter, snaplen: cap.snaplen, enabled: cap.enabled };

  return (
    <Page>
      <PageHead
        title={cap.name}
        back={{ href: "/captures", label: "Captures" }}
        intro={
          <span>
            On <code style={{ fontFamily: font.mono }}>{cap.iface}</code> · {snaplenLabel(cap.snaplen).toLowerCase()} of each packet ·{" "}
            {cap.filter ? (
              <>
                only <code style={{ fontFamily: font.mono }}>{cap.filter}</code>
              </>
            ) : (
              "all traffic"
            )}
          </span>
        }
        actions={<CaptureActions capture={view} interfaces={interfaceOptions(agent.status)} compact={false} />}
      />

      {!agent.live && cap.enabled ? <Notice tone="warn">The capture service isn&apos;t running, so nothing new is being recorded. What was recorded before is below.</Notice> : null}
      {cap.enabled && agent.live && st?.error ? (
        <Notice tone="bad" title="It isn't recording">
          {st.error.replace(/^dumpcap:\s*/, "")}
        </Notice>
      ) : null}

      <div style={s.grid(190, space.md)}>
        <Stat
          label="Status"
          value={!cap.enabled ? "Stopped" : !agent.live ? "Not running" : st?.error ? "Failed" : st?.running ? "Recording" : "Starting"}
          tone={!cap.enabled ? undefined : st?.running && agent.live ? "ok" : "bad"}
          detail={cap.enabled && st?.running && st.since ? `Since ${timeAgo(st.since, now)}${st.restarts ? `, restarted ${st.restarts}×` : ""}` : !cap.enabled ? "What it recorded is kept" : undefined}
        />
        <Stat label="Kept" value={bytes(u.bytes)} detail={u.oldest ? `From ${timeAgo(u.oldest, now)}, in ${u.files} file${u.files === 1 ? "" : "s"}` : "Nothing yet"} />
        <Stat label="Growing by" value={u.bytesPerDay ? `${bytes(u.bytesPerDay)} a day` : "—"} detail={u.bytesPerDay ? "At the last day's rate" : "Measured after 15 minutes"} />
        <Stat
          label="Room for"
          value={fitDays === null || fitDays >= config.capture.keepDays ? `${config.capture.keepDays} days` : `${fitDays < 1 ? fitDays.toFixed(1) : Math.floor(fitDays)} days`}
          tone={fitDays !== null && fitDays < config.capture.keepDays ? "warn" : undefined}
          detail={fitDays !== null && fitDays < config.capture.keepDays ? "At this rate, alone. Oldest files go first." : `Keeps ${config.capture.keepDays} days, as set`}
        />
      </div>

      {files.length ? (
        <Explorer captureId={cap.id} name={cap.name} tz={process.env.TZ?.trim() || serverTimeZone()} now={now} initial={{ end, span, filter: (sp.filter ?? "").slice(0, 1000), tab }} timeline={timeline(files, now)} />
      ) : (
        <p style={{ margin: 0, color: color.muted }}>Nothing recorded yet. Packets show here a few seconds after the capture starts.</p>
      )}
    </Page>
  );
}
