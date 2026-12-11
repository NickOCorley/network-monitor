import "server-only";

/**
 * Password hashing for local accounts: scrypt (N=2^15, r=8, p=1) with a random 16-byte salt.
 * Stored as "scrypt$<N>$<r>$<p>$<salt b64>$<hash b64>", so the cost can be raised later and old
 * hashes still verify.
 */
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";

const N = 2 ** 15;
const R = 8;
const P = 1;
const KEYLEN = 32;

function derive(password: string, salt: Buffer, opts: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, KEYLEN, { ...opts, maxmem: 128 * (opts.N ?? N) * (opts.r ?? R) * 2 }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await derive(password, salt, { N, r: R, p: P });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !n || !r || !p || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const actual = await derive(password, Buffer.from(salt, "base64"), { N: Number(n), r: Number(r), p: Number(p) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** A hash of a random password, verified against when the user name doesn't exist (same timing). */
let dummy: Promise<string> | null = null;
export function dummyHash(): Promise<string> {
  return (dummy ??= hashPassword(randomBytes(16).toString("hex")));
}

const COMMON = new Set([
  "password", "password1", "password123", "passw0rd", "changeme", "change-me", "letmein", "welcome", "welcome1", "admin", "administrator",
  "qwerty", "qwertyuiop", "123456789012", "iloveyou", "monkey", "dragon", "sunshine", "football", "baseball", "network", "networkmonitor",
]);

/** Why a new password isn't good enough, or null when it is. */
export function passwordProblem(password: string, username: string): string | null {
  if (password.length < 12) return "Use at least 12 characters. A few random words work well.";
  if (password.length > 256) return "Use at most 256 characters.";
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || COMMON.has(lower.replace(/[0-9!@#$%^&*.]+$/, ""))) return "That password is too common. Pick something else.";
  if (username && lower.includes(username.toLowerCase())) return "Don't include the user name in the password.";
  if (new Set(password).size < 5) return "Use more different characters.";
  return null;
}
