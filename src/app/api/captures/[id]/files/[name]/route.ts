/** One of a capture's files, as dumpcap wrote it. */
import fs from "node:fs";
import { Readable } from "node:stream";
import { apiUser, json } from "@/lib/api-guard";
import { captureFile } from "@/lib/capture/store";
import { captureById } from "@/lib/capture/request";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string; name: string }> }) {
  const user = await apiUser(req);
  if (user instanceof Response) return user;
  const p = await params;
  const cap = await captureById(p.id);
  if (!cap) return json({ error: "That capture was deleted." }, 404);
  const f = await captureFile(cap.id, p.name);
  if (!f) return json({ error: "That file has been deleted (it was older than what's kept)." }, 404);
  const stream = fs.createReadStream(/* turbopackIgnore: true */ f.path);
  req.signal.addEventListener("abort", () => stream.destroy());
  const name = `${cap.name.replace(/[^\w.-]+/g, "_")}_${f.name}`;
  return new Response(Readable.toWeb(stream) as ReadableStream, {
    headers: { "Content-Type": "application/vnd.tcpdump.pcap", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}
