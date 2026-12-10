import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { verifyDomainUser } from "@/poller/ad";
import { config } from "./config";
import { loadSettings } from "./settings-store";
import { SESSION_COOKIE } from "./session-cookie";

/**
 * Signed-cookie sessions. Two ways to sign in:
 *  - the local admin account (ADMIN_USERNAME / ADMIN_PASSWORD), always available as a break-glass login;
 *  - domain accounts (AD_LOGIN=true), optionally limited to AD_LOGIN_GROUP.
 */

export type User = { username: string; name: string; via: "local" | "ad" };

const SESSION_HOURS = 12;

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error("SESSION_SECRET must be set to a random string of at least 32 characters");
  return s;
}

const sign = (payload: string) => createHmac("sha256", secret()).update(payload).digest("base64url");

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export function encodeSession(user: User): string {
  const payload = Buffer.from(JSON.stringify({ ...user, exp: Date.now() + SESSION_HOURS * 3600_000 })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function decodeSession(token: string | undefined): User | null {
  if (!token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !safeEqual(sig, sign(payload))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as User & { exp: number };
    if (typeof data.exp !== "number" || data.exp < Date.now()) return null;
    return { username: data.username, name: data.name, via: data.via };
  } catch {
    return null;
  }
}

export async function currentUser(): Promise<User | null> {
  return decodeSession((await cookies()).get(SESSION_COOKIE)?.value);
}

/** Every page and server action behind the login calls this first. */
export async function requireUser(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/login");
  await loadSettings();
  return user;
}

export function loginMethods() {
  return { local: Boolean(process.env.ADMIN_PASSWORD), ad: config.ad.loginEnabled };
}

export async function checkCredentials(username: string, password: string): Promise<User | null> {
  await loadSettings();
  const adminUser = process.env.ADMIN_USERNAME?.trim() || "admin";
  const adminPassword = process.env.ADMIN_PASSWORD ?? "";
  if (adminPassword && username.toLowerCase() === adminUser.toLowerCase() && safeEqual(password, adminPassword)) {
    return { username: adminUser, name: "Administrator", via: "local" };
  }
  try {
    const name = await verifyDomainUser(username, password);
    if (name) return { username, name, via: "ad" };
  } catch (err) {
    console.error("[auth] domain sign-in failed:", (err as Error).message);
  }
  return null;
}

export async function startSession(user: User) {
  (await cookies()).set(SESSION_COOKIE, encodeSession(user), {
    httpOnly: true,
    sameSite: "lax",
    // The portal is usually served over plain HTTP on the LAN; set COOKIE_SECURE=true behind HTTPS.
    secure: process.env.COOKIE_SECURE === "true",
    path: "/",
    maxAge: SESSION_HOURS * 3600,
  });
}

export async function endSession() {
  (await cookies()).delete(SESSION_COOKIE);
}
