/**
 * The capture explorer's data, read with tshark: ?view=packets (a page of the packet list),
 * packet (one packet's tree and bytes), follow (a TCP or UDP conversation) or stats.
 */
import { apiUser, json } from "@/lib/api-guard";
import { captureFile, captureFiles, filesInWindow } from "@/lib/capture/store";
import { captureById, filterOf, MAX_FILTER, windowOf } from "@/lib/capture/request";
import { checkDisplayFilter, followStream, listPackets, packetDetail, windowStats } from "@/lib/capture/tshark";

export const dynamic = "force-dynamic";

const DAY = 86_400_000 + 60_000;

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await apiUser(req);
  if (user instanceof Response) return user;
  const cap = await captureById((await params).id);
  if (!cap) return json({ error: "That capture was deleted." }, 404);
  const q = new URL(req.url).searchParams;
  const view = q.get("view");
  const filter = filterOf(q);
  if (filter.length > MAX_FILTER) return json({ error: `A filter can be at most ${MAX_FILTER} characters.` }, 400);

  try {
    if (view === "packets" || view === "stats") {
      const w = windowOf(q, DAY);
      if (!w) return json({ error: "Pick a time span of at most a day." }, 400);
      const files = filesInWindow(await captureFiles(cap.id), w.from, w.to);
      if (view === "stats") return json(await windowStats(files, w.from, w.to, filter, req.signal));
      const limit = Math.min(1000, Math.max(50, Number(q.get("limit")) || 500));
      const after = /^cap_\d+_\d{14}\.pcapng:\d+$/.test(q.get("after") ?? "") ? { file: q.get("after")!.split(":")[0]!, frame: Number(q.get("after")!.split(":")[1]) } : null;
      return json({ ...(await listPackets(files, w.from, w.to, filter, limit, after, req.signal)), files: files.length });
    }
    if (view === "packet" || view === "follow") {
      const f = await captureFile(cap.id, q.get("file") ?? "");
      if (!f) return json({ error: "That part of the capture has been deleted (it was older than what's kept)." }, 404);
      if (view === "packet") {
        const frame = Number(q.get("frame"));
        if (!Number.isInteger(frame) || frame <= 0) return json({ error: "Which packet?" }, 400);
        const d = await packetDetail(f, frame, req.signal);
        return json({ tree: d.tree, bytes: d.bytes ? Buffer.from(d.bytes).toString("base64") : null, error: d.error });
      }
      const proto = q.get("proto") === "udp" ? "udp" : "tcp";
      const stream = Number(q.get("stream"));
      if (!Number.isInteger(stream) || stream < 0) return json({ error: "Which conversation?" }, 400);
      const s = await followStream(f, proto, stream, req.signal);
      return json({ nodes: s.nodes, chunks: s.chunks.map((c) => ({ from: c.from, data: Buffer.from(c.data).toString("base64") })), truncated: s.truncated, error: s.error, file: { start: f.start, end: f.end } });
    }
    if (view === "check") return json({ error: await checkDisplayFilter(filter, req.signal) });
    if (view === "files") {
      const w = windowOf(q, 91 * DAY);
      if (!w) return json({ error: "Which stretch of time?" }, 400);
      return json({ files: filesInWindow(await captureFiles(cap.id), w.from, w.to).map((x) => ({ name: x.name, start: x.start, end: x.end, size: x.size })) });
    }
    return json({ error: "Unknown view." }, 400);
  } catch (e) {
    if (req.signal.aborted) return json({ error: "Cancelled." }, 499);
    return json({ error: e instanceof Error ? e.message : String(e) }, 503);
  }
}
