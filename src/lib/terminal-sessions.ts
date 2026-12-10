/**
 * Live SSH sessions for the browser terminal. Each one belongs to the portal user who opened it.
 * Output is kept in a short replay buffer with sequence numbers, so a browser that reconnects its
 * stream (EventSource does that on its own) picks up exactly where it left off.
 *
 * Kept on globalThis: route handlers can be bundled separately and must all see the same sessions.
 */
import { randomUUID } from "node:crypto";
import type { Client, ClientChannel } from "ssh2";
import { plainText } from "@/lib/ssh";
import { logEvent } from "@/poller/inventory";

type Chunk = { seq: number; data: Buffer };
type Listener = { chunk: (c: Chunk) => void; end: (reason: string) => void };

export type TerminalSession = {
  id: string;
  user: string;
  deviceId: number;
  label: string;
  target: string;
  client: Client;
  stream: ClientChannel;
  chunks: Chunk[];
  bytes: number;
  seq: number;
  listeners: Set<Listener>;
  ended: string | null;
  startedAt: number;
  lastInputAt: number;
  detachedSince: number | null;
};

const MAX_REPLAY_BYTES = 512 * 1024;
const DETACHED_LIMIT_MS = 2 * 60_000;
const IDLE_LIMIT_MS = 60 * 60_000;
export const MAX_SESSIONS_PER_USER = 8;

const g = globalThis as unknown as { __nmTerminals?: Map<string, TerminalSession>; __nmTerminalSweep?: NodeJS.Timeout };
export const sessions = (g.__nmTerminals ??= new Map());

function minutes(ms: number) {
  const m = Math.round(ms / 60_000);
  return m < 1 ? "less than a minute" : m === 1 ? "1 minute" : `${m} minutes`;
}

/**
 * `autoLogin`: some switches (Dell PowerConnect / X series) ask for a username and password again
 * inside the SSH session. With a saved login, answer those first prompts so the user lands at the CLI.
 */
export function startSession(
  s: Omit<TerminalSession, "id" | "chunks" | "bytes" | "seq" | "listeners" | "ended" | "startedAt" | "lastInputAt" | "detachedSince">,
  autoLogin?: { username: string; password: string },
): TerminalSession {
  const session: TerminalSession = { ...s, id: randomUUID(), chunks: [], bytes: 0, seq: 0, listeners: new Set(), ended: null, startedAt: Date.now(), lastInputAt: Date.now(), detachedSince: Date.now() };
  const push = (data: Buffer) => {
    const chunk = { seq: ++session.seq, data };
    session.chunks.push(chunk);
    session.bytes += data.length;
    while (session.bytes > MAX_REPLAY_BYTES && session.chunks.length > 1) session.bytes -= session.chunks.shift()!.data.length;
    for (const l of session.listeners) l.chunk(chunk);
    if (pendingLogin && Date.now() - session.startedAt < 15_000) {
      tail = (tail + data.toString("utf8")).slice(-200);
      const last = plainText(tail).trimEnd().split("\n").pop() ?? "";
      if (pendingLogin.user && /(user ?name|login):\s*$/i.test(last)) {
        pendingLogin.user = false;
        tail = "";
        s.stream.write(`${autoLogin!.username}\r`);
      } else if (!pendingLogin.user && pendingLogin.pass && /password:\s*$/i.test(last)) {
        pendingLogin = null;
        s.stream.write(`${autoLogin!.password}\r`);
      }
    }
  };
  // Only answers a username prompt that comes first, then the password prompt right after it.
  let pendingLogin: { user: boolean; pass: boolean } | null = autoLogin?.username && autoLogin.password ? { user: true, pass: true } : null;
  let tail = "";
  s.stream.on("data", push);
  s.stream.stderr.on("data", push);
  s.stream.on("close", () => endSession(session, "The device closed the session."));
  s.client.on("close", () => endSession(session, "The connection closed."));
  s.client.on("error", (err) => endSession(session, `Connection error: ${err.message}`));
  sessions.set(session.id, session);
  sweep();
  return session;
}

export function endSession(s: TerminalSession, reason: string) {
  if (s.ended) return;
  s.ended = reason;
  try {
    s.stream.end();
  } catch {}
  s.client.end();
  for (const l of s.listeners) l.end(reason);
  void logEvent({ deviceId: s.deviceId, label: s.label, type: "access", message: `SSH session by ${s.user} to ${s.target} ended after ${minutes(Date.now() - s.startedAt)}` }).catch(() => {});
  // Keep it briefly so a stream that reconnects still learns why it ended.
  setTimeout(() => sessions.delete(s.id), 60_000).unref();
}

/** Subscribes to output after `afterSeq`; returns the unsubscribe function. */
export function attach(s: TerminalSession, afterSeq: number, l: Listener): () => void {
  for (const c of s.chunks) if (c.seq > afterSeq) l.chunk(c);
  if (s.ended) {
    l.end(s.ended);
    return () => {};
  }
  s.listeners.add(l);
  s.detachedSince = null;
  return () => {
    s.listeners.delete(l);
    if (!s.listeners.size) s.detachedSince = Date.now();
  };
}

export function sessionFor(id: string, user: string): TerminalSession | undefined {
  const s = sessions.get(id);
  return s && s.user === user ? s : undefined;
}

/** Closes sessions nobody is watching, or nobody has typed in for an hour. */
function sweep() {
  if (g.__nmTerminalSweep) return;
  g.__nmTerminalSweep = setInterval(() => {
    const now = Date.now();
    for (const s of sessions.values()) {
      if (s.ended) continue;
      if (s.detachedSince && now - s.detachedSince > DETACHED_LIMIT_MS) endSession(s, "The browser window was closed.");
      else if (now - s.lastInputAt > IDLE_LIMIT_MS) endSession(s, "Closed after an hour without typing.");
    }
  }, 15_000);
  g.__nmTerminalSweep.unref();
}
