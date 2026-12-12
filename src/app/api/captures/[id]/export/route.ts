/** A stretch of a capture (and optionally only what a display filter matches) as one .pcapng file for Wireshark. */
import { Readable } from "node:stream";
import { apiUser, json } from "@/lib/api-guard";
import { captureFiles, filesInWindow } from "@/lib/capture/store";
import { captureById, filterOf, MAX_FILTER, windowOf } from "@/lib/capture/request";
import { checkDisplayFilter, exportStream } from "@/lib/capture/tshark";

export const dynamic = "force-dynamic";

const stamp = (d: Date) => d.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await apiUser(req);
  if (user instanceof Response) return user;
  const cap = await captureById((await params).id);
  if (!cap) return json({ error: "That capture was deleted." }, 404);
  const q = new URL(req.url).searchParams;
  const w = windowOf(q, 91 * 86_400_000);
  if (!w) return json({ error: "Which stretch of time?" }, 400);
  const filter = filterOf(q);
  if (filter.length > MAX_FILTER) return json({ error: `A filter can be at most ${MAX_FILTER} characters.` }, 400);
  const bad = await checkDisplayFilter(filter);
  if (bad) return json({ error: `Wireshark doesn't accept that filter: ${bad}` }, 400);
  const files = filesInWindow(await captureFiles(cap.id), w.from, w.to);
  if (!files.length) return json({ error: "Nothing was recorded in that stretch of time." }, 404);
  let stream: Readable;
  try {
    ({ stream } = await exportStream(files, w.from, w.to, filter));
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
  req.signal.addEventListener("abort", () => stream.destroy());
  const name = `${cap.name.replace(/[^\w.-]+/g, "_")}_${stamp(w.from)}_${stamp(w.to)}${filter ? "_filtered" : ""}.pcapng`;
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: { "Content-Type": "application/vnd.tcpdump.pcap", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}
