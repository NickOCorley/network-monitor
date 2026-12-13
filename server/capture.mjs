/**
 * Packet capture agent: the "capture" container runs this (same image as the portal, on the server's
 * own network, with CAP_NET_RAW and CAP_NET_ADMIN for dumpcap). No database and no secrets: the portal
 * and the agent share only the capture folder.
 *
 *   control.json   written by the portal: which captures to run, and how much to keep
 *   status.json    written here every 2 s: interfaces, disk, and each capture's state
 *   c<id>/         one folder per capture: dumpcap's ring files, cap_00001_20261211223500.pcapng
 *
 * File names carry the file's start time in UTC (dumpcap runs with TZ=UTC); a new file starts every
 * 5 minutes on the clock (or at 256 MB), so a time window maps to whole files. Retention, oldest
 * files first: older than keepDays, over maxBytes in all, or while the disk has less than minFreePct
 * free. A file still being written is never deleted. A capture's folder is deleted when the portal
 * drops it from control.json.
 *
 * On Windows (a native install) it's its own service, NetworkMonitorCapture, with Wireshark's dumpcap
 * and Npcap. Interfaces are then Npcap's device names, \Device\NPF_{GUID}, listed with Get-NetAdapter.
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const DIR = process.env.NM_CAPTURE_DIR || "/captures";
const CONTROL = path.join(DIR, "control.json");
const STATUS = path.join(DIR, "status.json");
const TICK_MS = 2000;
const PRUNE_MS = 30_000;
const RETRY_MS = 30_000;
const FILE_RE = /^cap_\d+_\d{14}\.pcapng$/;
// The same as src/lib/capture-options.ts.
const IFACE_RE = /^(?:[A-Za-z0-9._:@-]{1,32}|\\Device\\NPF_(?:\{[0-9A-Fa-f-]{36}\}|Loopback))$/;
// The portal's internal network (its database traffic): never recorded, whatever control.json says.
const INTERNAL_RE = /^(any|lo|docker\d*|br-.*|veth.*|\\Device\\NPF_Loopback)$/i;
const WINDOWS = process.platform === "win32";
// dumpcap names its files in local time; this makes that UTC (Windows' C runtime wants the offset).
const UTC_TZ = WINDOWS ? "UTC0" : "UTC";

const startedAt = new Date().toISOString();
/** id → { proc, key, since, error, exitedAt, restarts, stderr } */
const running = new Map();
let lastPrune = 0;
let stopping = false;

const log = (...a) => console.log(new Date().toISOString(), ...a);

function readControl() {
  try {
    const c = JSON.parse(fs.readFileSync(CONTROL, "utf8"));
    return {
      keepDays: Math.max(1, Number(c.keepDays) || 14),
      maxBytes: Math.max(1e9, Number(c.maxBytes) || 50e9),
      minFreePct: Math.min(50, Math.max(1, Number(c.minFreePct) || 10)),
      captures: (Array.isArray(c.captures) ? c.captures : []).filter((x) => Number.isInteger(x.id) && x.id > 0 && IFACE_RE.test(String(x.iface)))
        .map((x) => ({ ...x, blocked: INTERNAL_RE.test(String(x.iface)) })),
    };
  } catch {
    // No portal yet (or it's mid-write): keep doing what we were doing.
    return null;
  }
}

/** The server's network interfaces, from /sys (this container shares the server's network), or on Windows Get-NetAdapter's. */
function interfaces() {
  if (WINDOWS) return windowsInterfaces();
  try {
    return fs
      .readdirSync("/sys/class/net")
      .filter((n) => IFACE_RE.test(n))
      .map((name) => {
        const read = (f) => {
          try {
            return fs.readFileSync(`/sys/class/net/${name}/${f}`, "utf8").trim();
          } catch {
            return null;
          }
        };
        return { name, state: read("operstate"), mac: read("address"), speedMbps: Number(read("speed")) > 0 ? Number(read("speed")) : null, virtual: !fs.existsSync(`/sys/class/net/${name}/device`) };
      })
      .sort((a, b) => Number(a.virtual) - Number(b.virtual) || a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/** Windows: the adapters as Npcap names them, refreshed every 30 s (PowerShell takes a second to start). */
let winIfaces = [];
let winIfacesAt = 0;
let winIfacesBusy = false;
const PS_ADAPTERS =
  "$ErrorActionPreference='Stop'; ConvertTo-Json -Compress -InputObject @(Get-NetAdapter | Select-Object Name, Status, Speed, MacAddress, Virtual, InterfaceGuid)";

function windowsInterfaces() {
  if (!winIfacesBusy && Date.now() - winIfacesAt > 30_000) {
    winIfacesBusy = true;
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", PS_ADAPTERS], { timeout: 20_000, windowsHide: true }, (error, stdout) => {
      winIfacesBusy = false;
      winIfacesAt = Date.now();
      if (error) return log(`can't list network adapters: ${error.message}`);
      try {
        winIfaces = JSON.parse(String(stdout))
          .filter((a) => /^\{[0-9A-Fa-f-]{36}\}$/.test(String(a.InterfaceGuid)))
          .map((a) => ({
            name: `\\Device\\NPF_${a.InterfaceGuid}`,
            label: String(a.Name ?? ""),
            state: a.Status === "Up" ? "up" : String(a.Status ?? "unknown").toLowerCase(),
            mac: a.MacAddress ? String(a.MacAddress).replace(/-/g, ":").toLowerCase() : null,
            speedMbps: Number(a.Speed) > 0 ? Math.round(Number(a.Speed) / 1e6) : null,
            virtual: Boolean(a.Virtual),
          }))
          .sort((a, b) => Number(a.virtual) - Number(b.virtual) || a.label.localeCompare(b.label));
      } catch (e) {
        log(`can't read the network adapters: ${e.message}`);
      }
    });
  }
  return winIfaces;
}

const keyOf = (c) => JSON.stringify([c.iface, c.filter || "", Number(c.snaplen) || 0]);

function start(c) {
  const dir = path.join(DIR, `c${c.id}`);
  fs.mkdirSync(dir, { recursive: true });
  const args = ["-i", c.iface, "-q", "-b", "interval:300", "-b", "filesize:262144", "-w", path.join(dir, "cap.pcapng")];
  if (Number(c.snaplen) > 0) args.push("-s", String(Number(c.snaplen)));
  if (c.filter) args.push("-f", String(c.filter));
  const proc = spawn("dumpcap", args, { env: { ...process.env, TZ: UTC_TZ }, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  const st = { proc, key: keyOf(c), since: new Date().toISOString(), error: null, exitedAt: 0, restarts: (running.get(c.id)?.restarts ?? -1) + 1, stderr: "" };
  proc.stderr.on("data", (b) => {
    st.stderr = (st.stderr + b.toString()).slice(-4000);
  });
  proc.on("error", (e) => {
    st.error = e.message;
  });
  proc.on("exit", (code, signal) => {
    st.proc = null;
    st.exitedAt = Date.now();
    if (!st.stopped) {
      // dumpcap's own words, without its "Capturing on …" chatter.
      const said = st.stderr
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !/^Capturing on|^File:|^Packets/.test(l))
        .join(" ");
      st.error = said || st.error || `dumpcap stopped (${signal ?? `exit ${code}`})`;
      log(`capture ${c.id}: ${st.error}`);
    }
  });
  running.set(c.id, st);
  log(`capture ${c.id}: dumpcap ${args.join(" ")}`);
}

function stop(id) {
  const st = running.get(id);
  if (!st) return;
  st.stopped = true;
  st.proc?.kill("SIGTERM");
  running.delete(id);
}

function reconcile(ctl) {
  const want = new Map(ctl.captures.filter((c) => c.enabled !== false && !c.blocked).map((c) => [c.id, c]));
  for (const id of [...running.keys()]) {
    const w = want.get(id);
    if (!w || keyOf(w) !== running.get(id).key) stop(id);
  }
  for (const [id, c] of want) {
    const st = running.get(id);
    if (!st) start(c);
    // Crashed: try again every 30 s (an interface that's down, a bad filter fixed in the portal).
    else if (!st.proc && Date.now() - st.exitedAt > RETRY_MS) start(c);
  }
  // Data of captures the portal deleted.
  const known = new Set(ctl.captures.map((c) => `c${c.id}`));
  for (const d of safeReaddir(DIR)) {
    if (/^c\d+$/.test(d) && !known.has(d) && !running.has(Number(d.slice(1)))) {
      fs.rmSync(path.join(DIR, d), { recursive: true, force: true });
      log(`removed ${d}: the capture was deleted`);
    }
  }
}

function safeReaddir(p) {
  try {
    return fs.readdirSync(p);
  } catch {
    return [];
  }
}

/** Every ring file, oldest first, with whether dumpcap is still writing it (its capture's newest). */
function allFiles() {
  const out = [];
  for (const d of safeReaddir(DIR)) {
    if (!/^c\d+$/.test(d)) continue;
    const names = safeReaddir(path.join(DIR, d))
      .filter((n) => FILE_RE.test(n))
      .sort((a, b) => a.split("_")[2].localeCompare(b.split("_")[2]) || a.localeCompare(b));
    names.forEach((n, i) => {
      try {
        const st = fs.statSync(path.join(DIR, d, n));
        out.push({ path: path.join(DIR, d, n), start: n.split("_")[2], size: st.size, mtime: st.mtimeMs, open: i === names.length - 1 && running.get(Number(d.slice(1)))?.proc });
      } catch {
        /* deleted meanwhile */
      }
    });
  }
  return out.sort((a, b) => a.start.localeCompare(b.start) || a.mtime - b.mtime);
}

function disk() {
  try {
    const s = fs.statfsSync(DIR);
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch {
    return null;
  }
}

function prune(ctl) {
  const files = allFiles();
  const cutoff = Date.now() - ctl.keepDays * 86_400_000;
  let total = files.reduce((n, f) => n + f.size, 0);
  let removed = 0;
  const d0 = disk();
  let free = d0?.free ?? Infinity;
  const minFree = d0 ? (d0.total * ctl.minFreePct) / 100 : 0;
  for (const f of files) {
    if (f.open) continue;
    const old = f.mtime < cutoff;
    if (!old && total <= ctl.maxBytes && free >= minFree) break;
    try {
      fs.unlinkSync(f.path);
      total -= f.size;
      free += f.size;
      removed++;
    } catch {
      /* already gone */
    }
  }
  if (removed) log(`retention: removed ${removed} file(s)`);
}

function writeStatus(ctl) {
  const files = allFiles();
  const used = new Map();
  for (const f of files) {
    const id = Number(path.basename(path.dirname(f.path)).slice(1));
    used.set(id, (used.get(id) ?? 0) + f.size);
  }
  const caps = {};
  for (const c of ctl?.captures ?? []) {
    const st = running.get(c.id);
    caps[c.id] = {
      running: Boolean(st?.proc),
      since: st?.proc ? st.since : null,
      error: c.blocked ? "Not recorded: that is the portal's own internal network (its database traffic)." : st && !st.proc ? st.error : null,
      restarts: st?.restarts ?? 0,
      bytes: used.get(c.id) ?? 0,
    };
  }
  const body = JSON.stringify({ at: new Date().toISOString(), agentStartedAt: startedAt, pid: process.pid, interfaces: interfaces(), disk: disk(), usedBytes: files.reduce((n, f) => n + f.size, 0), captures: caps });
  const tmp = `${STATUS}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(tmp, body);
    renameRetry(tmp, STATUS);
    statusError = null;
  } catch (e) {
    // Said once, not every 2 seconds.
    if (statusError !== e.message) log(`can't write ${STATUS}: ${e.message}`);
    statusError = e.message;
  }
}
let statusError = null;

/**
 * Windows refuses to replace a file while anything else has it open without delete sharing
 * (antivirus scanning it, for one): try again for a moment. On Linux the first try settles it.
 */
function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try {
      return fs.renameSync(from, to);
    } catch (e) {
      if (!WINDOWS || i >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (i + 1));
    }
  }
}

let ctl = { keepDays: 14, maxBytes: 50e9, minFreePct: 10, captures: [] };
function tick() {
  if (stopping) return;
  ctl = readControl() ?? ctl;
  try {
    reconcile(ctl);
    if (Date.now() - lastPrune > PRUNE_MS) {
      lastPrune = Date.now();
      prune(ctl);
    }
  } catch (e) {
    log(`error: ${e.message}`);
  }
  writeStatus(ctl);
}

function shutdown() {
  stopping = true;
  for (const id of [...running.keys()]) stop(id);
  // dumpcap closes its file on SIGTERM; give it a moment.
  setTimeout(() => process.exit(0), 1500);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

fs.mkdirSync(DIR, { recursive: true });
log(`capture agent watching ${DIR}`);
tick();
setInterval(tick, TICK_MS);
