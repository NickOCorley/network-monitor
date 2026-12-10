/**
 * One terminal session. GET streams output as server-sent events (base64 chunks with sequence ids,
 * so a reconnecting EventSource resumes via Last-Event-ID). POST sends keystrokes or a new window
 * size. DELETE disconnects.
 */
import { apiUser, json } from "@/lib/api-guard";
import { attach, endSession, sessionFor } from "@/lib/terminal-sessions";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  const user = await apiUser(req);
  if (user instanceof Response) return user;
  const s = sessionFor((await params).id, user.username);
  if (!s) return json({ error: "This terminal session has ended." }, 404);
  const after = Number(req.headers.get("last-event-id") ?? new URL(req.url).searchParams.get("after") ?? 0) || 0;

  const enc = new TextEncoder();
  let stop = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(ctrl) {
      let open = true;
      const send = (text: string) => {
        if (!open) return;
        try {
          ctrl.enqueue(enc.encode(text));
        } catch {
          open = false;
        }
      };
      const ping = setInterval(() => send(": ping\n\n"), 15_000);
      let detach = () => {};
      stop = () => {
        if (!open) return;
        open = false;
        clearInterval(ping);
        detach();
        try {
          ctrl.close();
        } catch {}
      };
      send("retry: 2000\n\n");
      detach = attach(s, after, {
        chunk: (c) => send(`id: ${c.seq}\ndata: ${c.data.toString("base64")}\n\n`),
        end: (reason) => {
          send(`event: end\ndata: ${JSON.stringify(reason)}\n\n`);
          stop();
        },
      });
      req.signal.addEventListener("abort", () => stop());
    },
    cancel() {
      stop();
    },
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      // no-transform keeps the server's gzip from buffering the stream.
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function POST(req: Request, { params }: Ctx) {
  const user = await apiUser(req);
  if (user instanceof Response) return user;
  const s = sessionFor((await params).id, user.username);
  if (!s || s.ended) return json({ error: s?.ended ?? "This terminal session has ended." }, 410);
  const body = (await req.json().catch(() => ({}))) as { data?: string; cols?: number; rows?: number };
  if (typeof body.data === "string" && body.data) {
    s.lastInputAt = Date.now();
    s.stream.write(body.data);
  }
  if (typeof body.cols === "number" && typeof body.rows === "number" && body.cols > 0 && body.rows > 0) {
    s.stream.setWindow(Math.min(200, Math.round(body.rows)), Math.min(500, Math.round(body.cols)), 0, 0);
  }
  return json({ ok: true });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const user = await apiUser(req);
  if (user instanceof Response) return user;
  const s = sessionFor((await params).id, user.username);
  if (s) endSession(s, "Disconnected.");
  return json({ ok: true });
}
