/** Opens an SSH terminal session to a device. Output is read from /api/terminal/[id]. */
import { db } from "@/db";
import { deviceSsh } from "@/db/schema";
import { apiUser, json } from "@/lib/api-guard";
import { encrypt } from "@/lib/settings-store";
import { HostKeyChanged, loadSsh, rememberHostKey, sshConnect } from "@/lib/ssh";
import { MAX_SESSIONS_PER_USER, sessions, startSession } from "@/lib/terminal-sessions";
import { displayName, logEvent } from "@/poller/inventory";

export const dynamic = "force-dynamic";

type Body = { deviceId?: number; cols?: number; rows?: number; username?: string; password?: string; save?: boolean };

const clamp = (v: unknown, lo: number, hi: number, dflt: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : dflt);

export async function POST(req: Request) {
  const user = await apiUser(req);
  if (user instanceof Response) return user;
  const body = (await req.json().catch(() => ({}))) as Body;
  const deviceId = Number(body.deviceId);
  if (!Number.isInteger(deviceId)) return json({ error: "Which device?" }, 400);
  const open = [...sessions.values()].filter((s) => s.user === user.username && !s.ended).length;
  if (open >= MAX_SESSIONS_PER_USER) return json({ error: `You already have ${open} terminals open. Close one first.` }, 429);

  const loaded = await loadSsh(deviceId);
  if (!loaded) return json({ error: "Device not found." }, 404);
  const { device, ssh } = loaded;
  const typed = body.username?.trim();
  const login = typed ? { username: typed, password: body.password ?? "" } : loaded.login;
  if (!login.username) return json({ error: "needLogin" }, 400);
  const port = ssh?.port ?? 22;

  let conn;
  try {
    conn = await sshConnect({ host: device.ip, port, expectedHostKey: ssh?.hostKey, ...login });
  } catch (err) {
    return json({ error: (err as Error).message, hostKeyChanged: err instanceof HostKeyChanged }, 502);
  }
  await rememberHostKey(deviceId, conn.hostKey, ssh?.hostKey);
  if (typed && body.save) {
    const set = { username: typed, password: body.password ? encrypt(body.password) : null, updatedAt: new Date() };
    await db().insert(deviceSsh).values({ deviceId, ...set }).onConflictDoUpdate({ target: deviceSsh.deviceId, set });
  }

  const cols = clamp(body.cols, 20, 500, 120);
  const rows = clamp(body.rows, 5, 200, 32);
  let stream;
  try {
    stream = await new Promise<import("ssh2").ClientChannel>((resolve, reject) =>
      conn.client.shell({ term: "xterm-256color", cols, rows }, (err, s) => (err ? reject(err) : resolve(s))),
    );
  } catch (err) {
    conn.client.end();
    return json({ error: `Logged in, but the device wouldn't open a shell: ${(err as Error).message}` }, 502);
  }
  const label = displayName(device);
  const target = `${device.ip}${port === 22 ? "" : `:${port}`} as ${login.username}`;
  const session = startSession({ user: user.username, deviceId, label, target, client: conn.client, stream }, login.password ? { username: login.username, password: login.password } : undefined);
  await logEvent({ deviceId, label, type: "access", message: `SSH session opened by ${user.username} to ${target}` });
  return json({ id: session.id, hostKey: conn.hostKey, newHostKey: !ssh?.hostKey });
}

export async function GET() {
  return json({ error: "Use POST." }, 405);
}

