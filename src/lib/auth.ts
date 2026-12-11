import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { count, eq, sql } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { localUsers, type LocalUser } from "@/db/schema";
import { verifyDomainUser } from "@/poller/ad";
import { config } from "./config";
import { dummyHash, verifyPassword } from "./passwords";
import { secret as readSecret } from "./secrets";
import { loadSettings } from "./settings-store";
import { SESSION_COOKIE } from "./session-cookie";

/**
 * Signed-cookie sessions. Two ways to sign in:
 *  - the local admin account, created on the first-run setup page (/setup) and stored as a scrypt
 *    hash; always available as a break-glass login;
 *  - domain accounts (AD_LOGIN=true), optionally limited to AD_LOGIN_GROUP.
 */

export type User = { username: string; name: string; via: "local" | "ad" };

const SESSION_HOURS = 12;

function secret(): string {
  const s = readSecret("SESSION_SECRET");
  if (!s || s.length < 32) throw new Error("The session secret must be set to a random string of at least 32 characters");
  return s;
}

const sign = (payload: string) => createHmac("sha256", secret()).update(payload).digest("base64url");

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

type Payload = User & { exp: number; ep?: number };

export function encodeSession(user: User, epoch?: number): string {
  const payload = Buffer.from(JSON.stringify({ ...user, exp: Date.now() + SESSION_HOURS * 3600_000, ...(epoch !== undefined ? { ep: epoch } : {}) })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function decodeSession(token: string | undefined): Payload | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !safeEqual(sig, sign(payload))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Payload;
    if (typeof data.exp !== "number" || data.exp < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

/* --------------------------- Local accounts --------------------------- */

const cache = globalThis as unknown as { __nmAdminExists?: boolean; __nmEpochs?: Map<string, { epoch: number | null; at: number }> };

/** Whether the admin account exists yet. Until it does, every page leads to /setup. */
export async function adminExists(): Promise<boolean> {
  if (cache.__nmAdminExists) return true;
  const [row] = await db().select({ n: count() }).from(localUsers);
  const exists = Boolean(row?.n);
  if (exists) cache.__nmAdminExists = true;
  return exists;
}

export function markAdminCreated() {
  cache.__nmAdminExists = true;
}

async function findLocal(username: string): Promise<LocalUser | undefined> {
  return (await db().select().from(localUsers).where(sql`lower(${localUsers.username}) = ${username.toLowerCase()}`).limit(1))[0];
}

/** A local session is valid only while its epoch matches the account's (changing the password bumps it). */
async function epochOf(username: string): Promise<number | null> {
  const map = (cache.__nmEpochs ??= new Map());
  const hit = map.get(username);
  if (hit && Date.now() - hit.at < 15_000) return hit.epoch;
  const row = await findLocal(username);
  const epoch = row ? row.sessionEpoch : null;
  map.set(username, { epoch, at: Date.now() });
  return epoch;
}

export function forgetEpoch(username: string) {
  cache.__nmEpochs?.delete(username);
}

/* ---------------------------- Sign-in limits --------------------------- */

/**
 * Failed sign-ins per user name in the last 15 minutes. Each failure adds a growing delay, and after
 * 10 the name is locked for 15 minutes, so passwords can't be guessed at speed.
 */
const failures = (globalThis as unknown as { __nmLoginFails?: Map<string, number[]> }).__nmLoginFails ?? new Map<string, number[]>();
(globalThis as unknown as { __nmLoginFails?: Map<string, number[]> }).__nmLoginFails = failures;
const WINDOW_MS = 15 * 60_000;

function recentFailures(name: string): number[] {
  const list = (failures.get(name) ?? []).filter((t) => Date.now() - t < WINDOW_MS);
  failures.set(name, list);
  return list;
}

export function lockedFor(username: string): number {
  const list = recentFailures(username.toLowerCase());
  return list.length >= 10 ? Math.ceil((list[0]! + WINDOW_MS - Date.now()) / 60_000) : 0;
}

/* ------------------------------- Sessions ------------------------------ */

export async function currentUser(): Promise<User | null> {
  const data = decodeSession((await cookies()).get(SESSION_COOKIE)?.value);
  if (!data) return null;
  if (data.via === "local") {
    try {
      const epoch = await epochOf(data.username);
      if (epoch === null || epoch !== (data.ep ?? -1)) return null;
    } catch {
      return null; // database unavailable: fail closed
    }
  }
  return { username: data.username, name: data.name, via: data.via };
}

/** Every page and server action behind the login calls this first. */
export async function requireUser(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/login");
  await loadSettings();
  return user;
}

export async function loginMethods() {
  return { local: await adminExists().catch(() => false), ad: config.ad.loginEnabled };
}

export async function checkCredentials(username: string, password: string): Promise<{ user: User | null; lockedMinutes?: number }> {
  await loadSettings();
  const key = username.toLowerCase();
  const locked = lockedFor(key);
  if (locked) return { user: null, lockedMinutes: locked };

  let user: User | null = null;
  const local = await findLocal(username);
  // Same work whether or not the name exists, so timing doesn't reveal account names.
  const localOk = await verifyPassword(password, local?.passwordHash ?? (await dummyHash()));
  if (local && localOk) {
    await db().update(localUsers).set({ lastLoginAt: new Date() }).where(eq(localUsers.id, local.id));
    forgetEpoch(local.username);
    failures.delete(key);
    return { user: { username: local.username, name: "Administrator", via: "local" } };
  }
  try {
    const name = await verifyDomainUser(username, password);
    if (name) user = { username, name, via: "ad" };
  } catch (err) {
    console.error("[auth] domain sign-in failed:", (err as Error).message);
  }
  if (user) {
    failures.delete(key);
    return { user };
  }
  const list = recentFailures(key);
  list.push(Date.now());
  // 0.5 s, 1 s, 2 s … up to 8 s per failed attempt.
  await new Promise((r) => setTimeout(r, Math.min(8000, 250 * 2 ** list.length)));
  return { user: null };
}

export async function startSession(user: User) {
  const epoch = user.via === "local" ? ((await epochOf(user.username)) ?? 0) : undefined;
  // HTTPS-only cookie whenever the portal is reached over HTTPS (through a reverse proxy, which sets
  // X-Forwarded-Proto). On plain HTTP a secure cookie would never be sent back, so it stays off there.
  const proto = (await headers()).get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  (await cookies()).set(SESSION_COOKIE, encodeSession(user, epoch), {
    httpOnly: true,
    sameSite: "lax",
    secure: proto === "https",
    path: "/",
    maxAge: SESSION_HOURS * 3600,
  });
}

export async function endSession() {
  (await cookies()).delete(SESSION_COOKIE);
}

/* -------------------------------- Setup -------------------------------- */

const setup = globalThis as unknown as { __nmSetupCode?: string };

/**
 * One-time code that proves the person on /setup can read the server's logs, so nobody else on the
 * network can claim the admin account first. New on every start until the account exists.
 */
export function setupCode(): string {
  if (!setup.__nmSetupCode) {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I
    const bytes = randomBytes(12);
    const chars = [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
    setup.__nmSetupCode = `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  }
  return setup.__nmSetupCode;
}

export function setupCodeMatches(entered: string): boolean {
  const norm = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return safeEqual(norm(entered), norm(setupCode()));
}
