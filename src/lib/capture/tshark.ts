/**
 * Reads capture files with Wireshark's own tools (tshark, mergecap, editcap), so filters, dissection
 * and statistics are exactly Wireshark's. At most two run at once, each with a time limit; user input
 * (display filters) is only ever one argument, never shell text.
 */
import "server-only";
import { spawn, type ChildProcess } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { firstPacketBytes, parseFollowRaw, parsePdml, parseStats, type DetailNode, type FollowedStream, type WindowStats } from "./parse";
import type { CaptureFile } from "./store";

const MAX_PARALLEL = 2;
/**
 * Windows has no sh and no process groups. There, several files are joined into a temporary file
 * with mergecap first (instead of piped into tshark), and processes are stopped one by one.
 */
const WINDOWS = process.platform === "win32";
/** For editcap and dumpcap: their times in UTC. Windows' C runtime wants the offset spelled out. */
const UTC_TZ = WINDOWS ? "UTC0" : "UTC";
/** tshark's exit code for a display filter it can't compile. */
const INVALID_FILTER = 4;
const QUEUE_WAIT_MS = 30_000;
let active = 0;
const queue: (() => void)[] = [];

/** Runs fn when one of the two slots is free. */
async function inSlot<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) throw new Error("Cancelled.");
  if (active >= MAX_PARALLEL) {
    await new Promise<void>((resolve, reject) => {
      const go = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        queue.splice(queue.indexOf(go), 1);
        reject(new Error("The server is busy reading other captures. Try again in a moment."));
      }, QUEUE_WAIT_MS);
      queue.push(go);
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        const i = queue.indexOf(go);
        if (i >= 0) queue.splice(i, 1);
        reject(new Error("Cancelled."));
      });
    });
  }
  active++;
  try {
    return await fn();
  } finally {
    active--;
    queue.shift()?.();
  }
}

/** tshark's complaint, without its caret lines and noise. */
function complaint(stderr: string): string | null {
  const lines = stderr
    .split(/\r?\n/)
    .map((l) => l.replace(/\x1b\[[0-9;]*m/g, ""))
    .filter((l) => l.trim() && !/^\s+\^|^\s{4}/.test(l) && !/Running as user|^Capturing on/.test(l));
  return lines.length ? lines.join(" ").replace(/^tshark:\s*/, "").slice(0, 500) : null;
}

type RunResult = { stdout: Buffer; stderr: string; code: number | null; timedOut: boolean };

/** Kills a process and everything it started (a pipeline runs in its own process group). */
function killAll(p: ChildProcess) {
  if (WINDOWS) return void p.kill();
  try {
    if (p.pid) process.kill(-p.pid, "SIGKILL");
  } catch {
    p.kill("SIGKILL");
  }
}

/** Spawn options: its own process group (so killAll stops a whole pipeline), except on Windows. */
const own = { detached: !WINDOWS, windowsHide: true } as const;

let mergeSeq = 0;

/** Windows: joins the files into one temporary file (deleted by the caller), in time order. */
async function mergeToTemp(files: CaptureFile[], signal?: AbortSignal): Promise<string> {
  const tmp = path.join(/* turbopackIgnore: true */ os.tmpdir(), `nm-merge-${process.pid}-${Date.now()}-${mergeSeq++}.pcapng`);
  const r = await run("mergecap", ["-a", "-F", "pcapng", "-w", tmp, ...files.map((f) => f.path)], { timeoutMs: 300_000, signal });
  if (r.code || r.timedOut) {
    await fsp.rm(/* turbopackIgnore: true */ tmp, { force: true });
    throw new Error(complaint(r.stderr) ?? "Couldn't join the capture files.");
  }
  return tmp;
}

function run(cmd: string, args: string[], opts: { timeoutMs?: number; maxBytes?: number; env?: Record<string, string>; signal?: AbortSignal } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...opts.env }, ...own });
    const out: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let timedOut = false;
    const max = opts.maxBytes ?? 64 * 1024 * 1024;
    const timer = setTimeout(() => {
      timedOut = true;
      killAll(p);
    }, opts.timeoutMs ?? 60_000);
    opts.signal?.addEventListener("abort", () => killAll(p));
    p.stdout!.on("data", (b: Buffer) => {
      size += b.length;
      if (size <= max) out.push(b);
      else killAll(p);
    });
    p.stderr!.on("data", (b: Buffer) => {
      stderr = (stderr + b.toString()).slice(-8000);
    });
    p.on("error", (e) => {
      stderr += e.message;
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout: Buffer.concat(out), stderr, code, timedOut });
    });
  });
}

const epoch = (d: Date) => (d.getTime() / 1000).toFixed(3);
const timeFilter = (from: Date, to: Date) => `frame.time_epoch >= ${epoch(from)} && frame.time_epoch < ${epoch(to)}`;
const withUser = (base: string, user: string) => (user.trim() ? `${base} && (${user.trim()})` : base);

/**
 * sh arguments that join the files with mergecap and pipe them into `tail`. editcap and tshark only
 * read standard input from a real pipe, not Node's (a socket), so the shell makes the pipe. File
 * names go in as positional parameters and filters through the environment (NM_*): never as shell text.
 */
const merged = (files: CaptureFile[], tail: string) => ["-c", `mergecap -a -F pcapng -w - "$@" | ${tail}`, "sh", ...files.map((f) => f.path)];

/** null if Wireshark accepts the display filter, else why not. */
export async function checkDisplayFilter(filter: string, signal?: AbortSignal): Promise<string | null> {
  if (!filter.trim()) return null;
  // tshark compiles the filter before it opens the file, and exits with 4 when the filter is wrong.
  const r = await inSlot(() => run("tshark", ["-n", "-r", WINDOWS ? "NUL" : "/dev/null", "-Y", filter], { timeoutMs: 15_000, signal }), signal);
  return r.code === INVALID_FILTER ? (complaint(r.stderr) ?? "Wireshark doesn't accept that filter.") : null;
}

/* ------------------------------------------------------------------ packet list */

export type PacketRow = {
  file: string;
  frame: number;
  /** Seconds since 1970, as tshark gives it (nanoseconds kept as text). */
  time: string;
  src: string;
  dst: string;
  protocol: string;
  length: number;
  info: string;
  tcpStream: number | null;
  udpStream: number | null;
  /** Wireshark's coloring rule ("TCP RST", "Bad TCP", "ARP"…). */
  color: string | null;
};
export type Cursor = { file: string; frame: number };
export type PacketPage = { rows: PacketRow[]; next: Cursor | null; error?: string; stoppedAt?: string };

const LIST_FIELDS = ["frame.number", "frame.time_epoch", "_ws.col.def_src", "_ws.col.def_dst", "_ws.col.protocol", "frame.len", "_ws.col.info", "tcp.stream", "udp.stream", "frame.coloring_rule.name"];

/** One page of packets in the window that match the display filter, oldest first, from the cursor on. */
export async function listPackets(files: CaptureFile[], from: Date, to: Date, filter: string, limit: number, after: Cursor | null, signal?: AbortSignal, budgetMs = 45_000): Promise<PacketPage> {
  return inSlot(async () => {
    const rows: PacketRow[] = [];
    const startAt = after ? Math.max(0, files.findIndex((f) => f.name === after.file)) : 0;
    const deadline = Date.now() + budgetMs;
    for (let i = startAt; i < files.length; i++) {
      const f = files[i]!;
      const left = deadline - Date.now();
      if (left <= 0) return { rows, next: rows.length ? { file: rows[rows.length - 1]!.file, frame: rows[rows.length - 1]!.frame } : null, stoppedAt: f.start.toISOString() };
      let base = timeFilter(from, to);
      if (after && f.name === after.file) base += ` && frame.number > ${after.frame}`;
      const want = limit + 1 - rows.length;
      const got = await readRows(f, withUser(base, filter), want, left, signal);
      if (signal?.aborted) return { rows, next: null };
      if (got.error) return { rows, next: null, error: got.error };
      rows.push(...got.rows);
      if (rows.length > limit) {
        rows.length = limit;
        const last = rows[rows.length - 1]!;
        return { rows, next: { file: last.file, frame: last.frame } };
      }
      if (got.timedOut) {
        const last = rows[rows.length - 1];
        return { rows, next: last ? { file: last.file, frame: last.frame } : null, stoppedAt: f.start.toISOString() };
      }
    }
    return { rows, next: null };
  }, signal);
}

/** Streams tshark's field output and stops it once `want` rows are in. */
function readRows(f: CaptureFile, filter: string, want: number, timeoutMs: number, signal?: AbortSignal): Promise<{ rows: PacketRow[]; error?: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const args = ["-n", "--color", "-r", f.path, "-Y", filter, "-T", "fields", "-E", "separator=/t", "-E", "occurrence=f", "-E", "quote=n"];
    for (const e of LIST_FIELDS) args.push("-e", e);
    const p: ChildProcess = spawn("tshark", args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const rows: PacketRow[] = [];
    let buf = "";
    let stderr = "";
    let done = false;
    let timedOut = false;
    let code: number | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      p.kill("SIGKILL");
      resolve({ rows, timedOut, error: code === INVALID_FILTER ? (complaint(stderr) ?? "Wireshark doesn't accept that filter.") : undefined });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      finish();
    }, timeoutMs);
    signal?.addEventListener("abort", finish);
    p.stdout!.on("data", (b: Buffer) => {
      buf += b.toString();
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        const c = line.replace(/\x1b\[[0-9;]*m/g, "").split("\t");
        if (c.length < 7 || !c[0]) continue;
        rows.push({
          file: f.name,
          frame: Number(c[0]),
          time: c[1] ?? "",
          src: c[2] ?? "",
          dst: c[3] ?? "",
          protocol: c[4] ?? "",
          length: Number(c[5]) || 0,
          info: c[6] ?? "",
          tcpStream: c[7] ? Number(c[7]) : null,
          udpStream: c[8] ? Number(c[8]) : null,
          color: c[9] || null,
        });
        if (rows.length >= want) return finish();
      }
    });
    p.stderr!.on("data", (b: Buffer) => {
      stderr = (stderr + b.toString()).slice(-4000);
    });
    p.on("close", (c) => {
      code = c;
      finish();
    });
    p.on("error", (e) => {
      stderr += e.message;
      finish();
    });
  });
}

/* ------------------------------------------------------------------ one packet */

export type PacketDetail = { tree: DetailNode[]; bytes: Uint8Array | null; error?: string };

/** The protocol tree and bytes of one packet, dissected with everything before it in its file (so TCP analysis is right). */
export async function packetDetail(f: CaptureFile, frame: number, signal?: AbortSignal): Promise<PacketDetail> {
  return inSlot(async () => {
    const sel = ["-n", "-r", f.path, "-c", String(frame), "-Y", `frame.number == ${frame}`];
    const [pdml, raw] = await Promise.all([run("tshark", [...sel, "-T", "pdml"], { timeoutMs: 60_000, maxBytes: 16 * 1024 * 1024, signal }), run("tshark", [...sel, "-F", "pcap", "-w", "-"], { timeoutMs: 60_000, maxBytes: 1024 * 1024, signal })]);
    if (pdml.timedOut) return { tree: [], bytes: null, error: "Reading the packet took too long." };
    const tree = parsePdml(pdml.stdout.toString("utf8"));
    if (!tree.length) return { tree, bytes: null, error: complaint(pdml.stderr) ?? `Packet ${frame} isn't in this file any more.` };
    return { tree, bytes: firstPacketBytes(new Uint8Array(raw.stdout)) };
  }, signal);
}

/* ------------------------------------------------------------------ follow stream */

export type Followed = FollowedStream & { error?: string; truncated: boolean };
const FOLLOW_MAX = 512 * 1024;

/** A TCP or UDP conversation's data, both directions, as Wireshark's Follow Stream shows it (within one file). */
export async function followStream(f: CaptureFile, proto: "tcp" | "udp", stream: number, signal?: AbortSignal): Promise<Followed> {
  return inSlot(async () => {
    const r = await run("tshark", ["-n", "-r", f.path, "-q", "-z", `follow,${proto},raw,${stream}`], { timeoutMs: 60_000, maxBytes: 4 * FOLLOW_MAX, signal });
    if (r.timedOut) return { nodes: ["", ""], chunks: [], truncated: false, error: "Reading the conversation took too long." };
    const s = parseFollowRaw(r.stdout.toString("utf8"));
    let total = 0;
    let truncated = r.stdout.length >= 4 * FOLLOW_MAX;
    const chunks = s.chunks.filter((c) => {
      total += c.data.length;
      if (total > FOLLOW_MAX) truncated = true;
      return total <= FOLLOW_MAX;
    });
    return { ...s, chunks, truncated, error: s.nodes[0] ? undefined : (complaint(r.stderr) ?? "No such conversation in this file.") };
  }, signal);
}

/* ------------------------------------------------------------------ statistics */

/** Protocol hierarchy, conversations and endpoints for the window and filter, read in one pass. */
export async function windowStats(files: CaptureFile[], from: Date, to: Date, filter: string, signal?: AbortSignal): Promise<WindowStats & { error?: string }> {
  const empty: WindowStats = { protocols: [], ip: [], tcp: [], udp: [], endpoints: [] };
  if (!files.length) return empty;
  return inSlot(async () => {
    const f = withUser(timeFilter(from, to), filter);
    const z = [`io,phs,${f}`, `conv,ip,${f}`, `conv,tcp,${f}`, `conv,udp,${f}`, `endpoints,ip,${f}`];
    const opts = { timeoutMs: 120_000, maxBytes: 32 * 1024 * 1024, signal };
    let r: RunResult;
    if (files.length === 1) r = await run("tshark", ["-n", "-r", files[0]!.path, "-q", ...z.flatMap((x) => ["-z", x])], opts);
    else if (WINDOWS) {
      let tmp: string;
      try {
        tmp = await mergeToTemp(files, signal);
      } catch (e) {
        return { ...empty, error: (e as Error).message };
      }
      try {
        r = await run("tshark", ["-n", "-r", tmp, "-q", ...z.flatMap((x) => ["-z", x])], opts);
      } finally {
        await fsp.rm(/* turbopackIgnore: true */ tmp, { force: true });
      }
    } else r = await run("sh", merged(files, `tshark -n -r - -q ${z.map((_, i) => `-z "$NM_Z${i}"`).join(" ")}`), { ...opts, env: Object.fromEntries(z.map((x, i) => [`NM_Z${i}`, x])) });
    if (r.timedOut) return { ...empty, error: "Counting took longer than 2 minutes. Pick a shorter time span." };
    const stats = parseStats(r.stdout.toString("utf8"));
    if (!stats.protocols.length && r.stderr.trim()) return { ...empty, error: complaint(r.stderr) ?? undefined };
    return stats;
  }, signal);
}

/* ------------------------------------------------------------------ export */

/** "2026-12-11 22:51:00.000" in UTC, for editcap -A/-B (run with TZ=UTC: the portal may set another zone). */
const editcapTime = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");

/**
 * The window (and display filter) as one pcapng file, streamed. Without a filter, only the first and
 * last files are cut to the window (editcap, to temporary files) and mergecap joins them with the
 * ones in between, so nothing is decoded. With a filter, tshark reads the joined files and keeps
 * what matches. Not in a slot: a download may take a while, and it streams rather than holding memory.
 */
export async function exportStream(files: CaptureFile[], from: Date, to: Date, filter: string): Promise<{ stream: Readable; done: Promise<string | null> }> {
  const temps: string[] = [];
  let p: ChildProcess;
  if (filter.trim()) {
    const f = withUser(timeFilter(from, to), filter);
    if (files.length === 1) p = spawn("tshark", ["-n", "-r", files[0]!.path, "-Y", f, "-F", "pcapng", "-w", "-"], { stdio: ["ignore", "pipe", "pipe"], ...own });
    else if (WINDOWS) {
      const tmp = await mergeToTemp(files);
      temps.push(tmp);
      p = spawn("tshark", ["-n", "-r", tmp, "-Y", f, "-F", "pcapng", "-w", "-"], { stdio: ["ignore", "pipe", "pipe"], ...own });
    } else p = spawn("sh", merged(files, 'tshark -n -r - -Y "$NM_FILTER" -F pcapng -w -'), { stdio: ["ignore", "pipe", "pipe"], ...own, env: { ...process.env, NM_FILTER: f } });
  } else {
    const parts: string[] = [];
    for (const f of files) {
      if (f.start.getTime() >= from.getTime() && f.end.getTime() < to.getTime()) {
        parts.push(f.path);
        continue;
      }
      const tmp = path.join(/* turbopackIgnore: true */ os.tmpdir(), `nm-export-${process.pid}-${Date.now()}-${temps.length}.pcapng`);
      temps.push(tmp);
      const r = await run("editcap", ["-F", "pcapng", "-A", editcapTime(from), "-B", editcapTime(to), f.path, tmp], { timeoutMs: 300_000, env: { TZ: UTC_TZ } });
      if (r.code) {
        await Promise.all(temps.map((t) => fsp.rm(/* turbopackIgnore: true */ t, { force: true })));
        throw new Error(complaint(r.stderr) ?? "Couldn't cut the capture to that time.");
      }
      parts.push(tmp);
    }
    p = spawn("mergecap", ["-a", "-F", "pcapng", "-w", "-", ...parts], { stdio: ["ignore", "pipe", "pipe"], ...own });
  }
  let stderr = "";
  p.stderr!.on("data", (b: Buffer) => (stderr = (stderr + b.toString()).slice(-4000)));
  const done = new Promise<string | null>((resolve) =>
    p.on("close", (code) => {
      void Promise.all(temps.map((t) => fsp.rm(/* turbopackIgnore: true */ t, { force: true }))).then(() => resolve(code ? (complaint(stderr) ?? `exit ${code}`) : null));
    }),
  );
  // A client that goes away stops it all.
  p.stdout!.on("close", () => killAll(p));
  return { stream: p.stdout!, done };
}
