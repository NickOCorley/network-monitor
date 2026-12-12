/**
 * SSH to network devices: shared by the browser terminal and configuration backups.
 *
 * - Credentials live per device in device_ssh, encrypted like portal settings.
 * - Host keys are trusted on first use: the SHA256 fingerprint is saved after the first successful
 *   login, and a different key is refused until someone clears it on the device page.
 * - Switches are often old, so legacy key exchanges and ciphers are allowed after the modern ones.
 */
import { createHash } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { Client, type ClientChannel } from "ssh2";
import { diffLines, structuredPatch } from "diff";
import { db } from "@/db";
import { configBackups, deviceSsh, devices, type Device, type DeviceSsh } from "@/db/schema";
import { decrypt } from "@/lib/settings-store";
import { displayName, logEvent } from "@/poller/inventory";

export type SshLogin = { username: string; password?: string; privateKey?: string; passphrase?: string };
export type SshTarget = SshLogin & { host: string; port: number; expectedHostKey?: string | null };

// Offered after ssh2's modern defaults, for older switch firmware.
const ALGORITHMS = {
  kex: { append: ["diffie-hellman-group-exchange-sha1", "diffie-hellman-group14-sha1", "diffie-hellman-group1-sha1"] },
  cipher: { append: ["aes256-cbc", "aes192-cbc", "aes128-cbc", "3des-cbc"] },
  serverHostKey: { append: ["ssh-dss"] },
  hmac: { append: ["hmac-md5", "hmac-sha1-96"] },
} as const;

export class HostKeyChanged extends Error {}

/** OpenSSH-style fingerprint: SHA256:<base64 without padding>. */
export function fingerprint(key: Buffer): string {
  return `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
}

function friendly(err: Error & { code?: string; level?: string }, t: SshTarget): Error {
  const m = err.message || String(err);
  if (err.code === "ECONNREFUSED") return new Error(`Nothing is accepting SSH connections on ${t.host} port ${t.port}.`);
  if (err.code === "EHOSTUNREACH" || err.code === "ENETUNREACH") return new Error(`${t.host} can't be reached from the monitor.`);
  if (err.code === "ETIMEDOUT" || /timed out/i.test(m)) return new Error(`No SSH answer from ${t.host} port ${t.port} (timed out).`);
  if (err.code === "ECONNRESET") return new Error(`${t.host} closed the connection. It may only allow SSH from certain addresses.`);
  if (/authentication methods failed/i.test(m)) return new Error(`${t.host} refused the login for "${t.username}". Check the username and password or key.`);
  if (/no matching/i.test(m)) return new Error(`The device and the monitor have no SSH algorithms in common (${m}).`);
  if (/Cannot parse privateKey|Encrypted private (OpenSSH )?key detected/i.test(m)) return new Error("The private key can't be read. Paste the whole key, and the passphrase if it has one.");
  return new Error(m);
}

/** Opens and authenticates a connection. Resolves with the client and the host key it presented. */
export function sshConnect(t: SshTarget, timeoutMs = 15_000): Promise<{ client: Client; hostKey: string }> {
  return new Promise((resolve, reject) => {
    const client = new Client();
    let hostKey = "";
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      client.end();
      reject(err);
    };
    // Many switches ask for the password through keyboard-interactive instead of "password".
    client.on("keyboard-interactive", (_name, _instructions, _lang, prompts, finish) => finish(prompts.map(() => t.password ?? "")));
    client.once("ready", () => {
      settled = true;
      resolve({ client, hostKey });
    });
    client.on("error", (err) => {
      if (t.expectedHostKey && hostKey && hostKey !== t.expectedHostKey) {
        fail(new HostKeyChanged(`The device's SSH host key has changed. Saved: ${t.expectedHostKey}, now: ${hostKey}. If the device was replaced or reset, forget the saved key on its page and connect again.`));
      } else fail(friendly(err, t));
    });
    client.once("close", () => fail(new Error(`${t.host} closed the connection before login finished.`)));
    try {
      client.connect({
        host: t.host,
        port: t.port,
        username: t.username,
        password: t.password || undefined,
        privateKey: t.privateKey || undefined,
        passphrase: t.passphrase || undefined,
        tryKeyboard: Boolean(t.password),
        readyTimeout: timeoutMs,
        keepaliveInterval: 30_000,
        algorithms: ALGORITHMS as never,
        hostVerifier: (key: Buffer) => {
          hostKey = fingerprint(key);
          return !t.expectedHostKey || t.expectedHostKey === hostKey;
        },
      });
    } catch (err) {
      fail(friendly(err as Error, t));
    }
  });
}

/**
 * Runs one command over an "exec" channel (no shell, no prompts) and collects what it printed. For
 * servers (Windows OpenSSH, Linux); switch CLIs mostly need the interactive shell in fetchConfig.
 */
export async function sshExec(t: SshTarget, command: string, timeoutMs = 120_000): Promise<{ stdout: string; stderr: string; code: number | null; hostKey: string }> {
  const { client, hostKey } = await sshConnect(t);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`The command didn't finish within ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs);
      client.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          reject(new Error(`${t.host} refused to run a command over SSH: ${err.message}`));
          return;
        }
        const out: Buffer[] = [];
        const errOut: Buffer[] = [];
        let code: number | null = null;
        stream.on("data", (b: Buffer) => out.push(b));
        stream.stderr.on("data", (b: Buffer) => errOut.push(b));
        stream.on("exit", (c: number | null) => (code = c));
        stream.on("close", () => {
          clearTimeout(timer);
          resolve({ stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(errOut).toString("utf8"), code, hostKey });
        });
      });
    });
  } finally {
    client.end();
  }
}

/** A device's saved SSH settings, secrets decrypted. */
export async function loadSsh(deviceId: number): Promise<{ device: Device; ssh: DeviceSsh | undefined; login: SshLogin & { enablePassword?: string } } | null> {
  const device = (await db().select().from(devices).where(eq(devices.id, deviceId)).limit(1))[0];
  if (!device) return null;
  const ssh = (await db().select().from(deviceSsh).where(eq(deviceSsh.deviceId, deviceId)).limit(1))[0];
  const open = (v: string | null | undefined) => {
    if (!v) return undefined;
    try {
      return decrypt(v);
    } catch {
      return undefined;
    }
  };
  return {
    device,
    ssh,
    login: { username: ssh?.username ?? "", password: open(ssh?.password), privateKey: open(ssh?.privateKey), passphrase: open(ssh?.passphrase), enablePassword: open(ssh?.enablePassword) },
  };
}

/** Saves the host key the first time a login succeeds. */
export async function rememberHostKey(deviceId: number, hostKey: string, saved: string | null | undefined) {
  if (saved || !hostKey) return;
  await db()
    .insert(deviceSsh)
    .values({ deviceId, hostKey, hostKeySavedAt: new Date() })
    .onConflictDoUpdate({ target: deviceSsh.deviceId, set: { hostKey, hostKeySavedAt: new Date() } });
}

/* ------------------------------ Configuration backups ------------------------------ */

/** Commands used when a device has none of its own. Setup commands print nothing and are not saved. */
export function defaultBackupCommands(d: Pick<Device, "vendor" | "sysDescr" | "kind">): string {
  const who = `${d.vendor ?? ""} ${d.sysDescr ?? ""}`.toLowerCase();
  if (/mikrotik|routeros/.test(who)) return "/export";
  if (/ubiquiti|ubnt/.test(who) && d.kind === "ap") return "cat /tmp/system.cfg";
  if (/juniper|junos/.test(who)) return "set cli screen-length 0\nshow configuration | display set";
  if (/hewlett|aruba|procurve/.test(who)) return "no page\nshow running-config";
  if (/fortinet|fortigate/.test(who)) return "show full-configuration";
  // Cisco IOS, Dell (N/S/X series), and most others.
  return "terminal length 0\nshow running-config";
}

const PAGER = /(--\s*more\s*--|<---\s*more\s*--->|\bmore:\s*<space>|press any key to continue|\(q\)uit)[^\n]*$/i;
const PASSWORD_PROMPT = /password:\s*$/i;
const USER_PROMPT = /(user ?name|login):\s*$/i;

/** Terminal output → plain text: drops color codes, applies backspaces and carriage-return overwrites. */
export function plainText(raw: string): string {
  let t = raw
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[()][A-Za-z0-9]/g, "")
    .replace(/\x1b[=>78DEHMc]/g, "")
    .replace(/\x07/g, "");
  // Backspaces erase the character before them (pagers use them to wipe "--More--").
  while (/[^\n]\x08/.test(t)) t = t.replace(/[^\n]\x08/g, "");
  t = t.replace(/\x08/g, "");
  return t
    .split("\n")
    .map((line) => {
      const l = line.replace(/\r+$/, "");
      const i = l.lastIndexOf("\r");
      return (i >= 0 ? l.slice(i + 1) : l).trimEnd();
    })
    .filter((line) => !/^\s*(--\s*more\s*--|<---\s*more\s*--->)\s*$/i.test(line))
    .join("\n");
}

/** Lines that change without anyone changing the configuration (clocks, uptimes, byte counts). */
function volatile(line: string): boolean {
  return (
    /^\s*[!#].*\d{1,2}:\d{2}:\d{2}/.test(line) ||
    /^\s*[!#].*up ?time/i.test(line) ||
    /^current configuration\s*:/i.test(line) ||
    /^building configuration/i.test(line) ||
    /^ntp clock-period/i.test(line) ||
    /^# .*by routeros/i.test(line)
  );
}

export function configHash(content: string): string {
  const stable = content
    .split("\n")
    .filter((l) => !volatile(l))
    .join("\n");
  return createHash("sha256").update(stable).digest("hex");
}

const REJECTED = /^\s*(% ?invalid input|% ?unknown command|% ?incomplete command|% ?unrecognized command|unrecognized command|invalid command|syntax error|error: )/im;

/**
 * Logs in with an interactive shell (many switch CLIs refuse "exec"), runs the commands and returns
 * what they printed: echoes, prompts and pager prompts removed.
 */
export async function fetchConfig(t: SshTarget & { enablePassword?: string }, commands: string[]): Promise<{ content: string; hostKey: string }> {
  const { client, hostKey } = await sshConnect(t);
  try {
    const stream: ClientChannel = await new Promise((resolve, reject) =>
      // Very wide and tall so nothing wraps and fewer devices page.
      client.shell({ term: "vt100", cols: 511, rows: 1000, width: 0, height: 0 }, (err, s) => (err ? reject(err) : resolve(s))),
    );
    let raw = "";
    let lastData = Date.now();
    let closed = false;
    const onData = (b: Buffer) => {
      raw += b.toString("utf8");
      lastData = Date.now();
      if (PAGER.test(plainText(raw.slice(-300)))) stream.write(" ");
    };
    stream.on("data", onData);
    stream.stderr.on("data", onData);
    stream.on("close", () => (closed = true));

    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    /** Waits until the output has been quiet for `quietMs`, optionally until it ends with `prompt`. */
    const settle = async (quietMs: number, maxMs: number, from: number, prompt?: string) => {
      const start = Date.now();
      while (!closed && Date.now() - start < maxMs) {
        await sleep(100);
        const quiet = Date.now() - lastData >= quietMs;
        if (!quiet) continue;
        if (!prompt) {
          if (raw.length > from) return true;
          continue;
        }
        const text = plainText(raw.slice(from)).trimEnd();
        if (text.endsWith(prompt)) return true;
      }
      return false;
    };
    const lastLine = (text: string) => plainText(text).trimEnd().split("\n").pop()?.trim() ?? "";

    if (!(await settle(1200, 15_000, 0))) throw new Error("The device opened a shell but never showed a prompt.");
    let prompt = lastLine(raw);
    // Some switches (Dell PowerConnect / X series) run a second login inside the SSH session.
    if (USER_PROMPT.test(prompt)) {
      let from = raw.length;
      stream.write(`${t.username}\n`);
      await settle(800, 10_000, from);
      if (PASSWORD_PROMPT.test(lastLine(raw))) {
        from = raw.length;
        stream.write(`${t.password ?? ""}\n`);
        await settle(1200, 10_000, from);
      }
      prompt = lastLine(raw);
      if (USER_PROMPT.test(prompt) || PASSWORD_PROMPT.test(prompt)) throw new Error("The login prompt inside the SSH session refused the saved username and password.");
    }
    if (PASSWORD_PROMPT.test(prompt)) throw new Error("The device asked for another password right after login.");

    /** "enable" as one step: answer its password prompt once, and insist on a privileged (#) prompt. */
    const enable = async () => {
      let from = raw.length;
      stream.write("enable\n");
      await settle(800, 10_000, from);
      if (PASSWORD_PROMPT.test(plainText(raw.slice(from)).trimEnd())) {
        from = raw.length;
        stream.write(`${t.enablePassword || t.password || ""}\n`);
        await settle(1200, 10_000, from);
      }
      const p = lastLine(raw);
      if (!p.endsWith("#") || PASSWORD_PROMPT.test(p)) {
        stream.write("\x03\n");
        throw new Error(`The device refused "enable"${t.enablePassword ? " with the saved enable password" : " with the login password"}. Set the enable password in this device's SSH settings.`);
      }
      prompt = p;
    };
    // User EXEC mode on Cisco/Dell-style CLIs (prompt ends in ">", but not MikroTik's "[admin@x] >").
    const wantsEnable = commands.some((c) => /^en(able)?$/i.test(c));
    if (/>$/.test(prompt) && !/^\[.*\]\s*>$/.test(prompt) && !wantsEnable) await enable();

    const outputs: string[] = [];
    for (const cmd of commands) {
      if (/^en(able)?$/i.test(cmd)) {
        await enable();
        continue;
      }
      const from = raw.length;
      stream.write(`${cmd}\n`);
      const ok = await settle(700, 120_000, from, prompt);
      if (!ok && closed) throw new Error(`The device closed the session while running "${cmd}".`);
      if (!ok) throw new Error(`"${cmd}" didn't finish within 2 minutes.`);
      const lines = plainText(raw.slice(from)).split("\n");
      // First line is the echoed command, last is the prompt again.
      if (lines.length && lines[0]!.includes(cmd.slice(0, 20))) lines.shift();
      if (lines.length && lines[lines.length - 1]!.trim() === prompt) lines.pop();
      const out = lines.join("\n").replace(/^\s*\n/, "").trimEnd();
      if (REJECTED.test(out) && out.split("\n").length < 6) {
        // A setup command this CLI doesn't know ("terminal length 0" on some Dells) is skipped; the pager is answered anyway.
        if (cmd !== commands[commands.length - 1]) continue;
        throw new Error(`The device rejected "${cmd}": ${out.split("\n").find((l) => l.trim())?.trim()}`);
      }
      if (out.trim()) outputs.push(out);
    }
    stream.write("exit\n");
    stream.end();
    const content = outputs.join("\n\n").trim();
    const real = content.split("\n").filter((l) => l.trim() && !PASSWORD_PROMPT.test(l) && !/^password:/i.test(l.trim()));
    if (real.length < 5) throw new Error(`The device didn't return a configuration${content ? `. It said: ${content.slice(0, 200)}` : "."}`);
    return { content: `${content}\n`, hostKey };
  } finally {
    client.end();
  }
}

/** Counts added and removed lines between two versions. */
export function lineChanges(before: string, after: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before, after)) {
    if (part.added) added += part.count ?? 0;
    else if (part.removed) removed += part.count ?? 0;
  }
  return { added, removed };
}

/**
 * Words after which a configuration line holds a secret: passwords, enable secrets, SNMP
 * communities, keys and pre-shared keys. Everything after the word is masked before the line goes
 * into an event (and from there into email or a chat channel). Masking too much is the safe way round.
 */
const SECRET_WORD = /\b(password|passwd|secret|community|key-string|pre-shared-key|psk|passphrase|auth-key|authentication-key|private-key|key|md5|sha\d*)\b/i;

export function maskSecrets(line: string): string {
  const m = SECRET_WORD.exec(line);
  return m ? `${line.slice(0, m.index + m[0].length)} ••••••` : line;
}

/**
 * The lines that changed between two versions, as "+ line" / "- line" under "@@ near line N"
 * headings, secrets masked, clock and uptime lines left out. At most `max` changed lines.
 */
export function changedLines(before: string, after: string, max = 40): string {
  const out: string[] = [];
  let shown = 0;
  let total = 0;
  for (const h of structuredPatch("before", "after", before, after, "", "", { context: 0 }).hunks) {
    const lines = h.lines.filter((l) => (l[0] === "+" || l[0] === "-") && l.slice(1).trim() && !volatile(l.slice(1)));
    if (!lines.length) continue;
    total += lines.length;
    if (shown >= max) continue;
    out.push(`@@ near line ${h.newStart}`);
    for (const l of lines.slice(0, max - shown)) out.push(`${l[0]} ${maskSecrets(l.slice(1).trim())}`);
    shown += Math.min(lines.length, max - shown);
  }
  if (total > shown) out.push(`… ${total - shown} more changed line${total - shown === 1 ? "" : "s"}`);
  return out.join("\n");
}

/** Backs up one device. Saves a new version only when the configuration changed. */
export async function backupDevice(deviceId: number): Promise<{ ok: boolean; message: string; changed: boolean }> {
  const loaded = await loadSsh(deviceId);
  if (!loaded) return { ok: false, message: "Device not found.", changed: false };
  const { device, ssh, login } = loaded;
  const name = displayName(device);
  const finish = async (ok: boolean, message: string, changed = false) => {
    await db().update(deviceSsh).set({ lastBackupAt: new Date(), lastBackupOk: ok, lastBackupMessage: message }).where(eq(deviceSsh.deviceId, deviceId));
    // Only the first failure in a row is worth an event.
    if (!ok && ssh?.lastBackupOk !== false) await logEvent({ deviceId, label: name, type: "changed", severity: "warn", message: `Configuration backup failed: ${message}` });
    return { ok, message, changed };
  };
  if (!ssh || !login.username) return finish(false, "No SSH login is saved for this device.");
  const commands = (ssh.backupCommands.trim() || defaultBackupCommands(device))
    .split("\n")
    .map((c) => c.trim())
    .filter(Boolean);
  let result: { content: string; hostKey: string };
  try {
    result = await fetchConfig({ host: device.ip, port: ssh.port, expectedHostKey: ssh.hostKey, ...login }, commands);
  } catch (err) {
    return finish(false, (err as Error).message);
  }
  await rememberHostKey(deviceId, result.hostKey, ssh.hostKey);
  const hash = configHash(result.content);
  const prev = (await db().select().from(configBackups).where(eq(configBackups.deviceId, deviceId)).orderBy(desc(configBackups.at)).limit(1))[0];
  if (prev?.hash === hash) return finish(true, `No change since ${prev.at.toLocaleString("en-US")}.`);
  const { added, removed } = prev ? lineChanges(prev.content, result.content) : { added: result.content.split("\n").length - 1, removed: 0 };
  const [saved] = await db()
    .insert(configBackups)
    .values({ deviceId, content: result.content, hash, bytes: Buffer.byteLength(result.content), added, removed })
    .returning({ id: configBackups.id });
  // A change to a running configuration is worth a warning: someone (or something) changed the device.
  await logEvent({
    deviceId,
    label: name,
    type: "changed",
    severity: prev ? "warn" : "info",
    message: prev ? `Configuration changed: ${added} line${added === 1 ? "" : "s"} added, ${removed} removed` : `First configuration backup saved (${added} lines)`,
    detail: prev ? changedLines(prev.content, result.content) || null : null,
    href: saved ? `/devices/${deviceId}/configs/${saved.id}` : null,
  });
  return finish(true, prev ? `Saved a new version (+${added} −${removed}).` : `Saved the first version (${added} lines).`, true);
}
