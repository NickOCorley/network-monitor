/** Read-only API tokens: making, checking and listing them. Server only. */
import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens } from "@/db/schema";

const PREFIX = "nm_";
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** A new token: returned once, stored only as a hash. */
export async function createApiToken(name: string, by: string): Promise<string> {
  const token = PREFIX + randomBytes(32).toString("base64url");
  await db().insert(apiTokens).values({ name, tokenHash: hash(token), prefix: token.slice(0, PREFIX.length + 6), createdBy: by });
  return token;
}

/**
 * The token's name when `Authorization: Bearer <token>` holds a valid one, else null. Notes when and
 * from where it was used (at most once a minute, to spare the database on every scrape).
 */
export async function checkApiToken(req: Request): Promise<string | null> {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(req.headers.get("authorization") ?? "");
  if (!m || !m[1]!.startsWith(PREFIX) || m[1]!.length > 200) return null;
  const [row] = await db().select().from(apiTokens).where(eq(apiTokens.tokenHash, hash(m[1]!)));
  if (!row) return null;
  if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
    const from = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || null;
    await db().update(apiTokens).set({ lastUsedAt: new Date(), lastUsedFrom: from }).where(eq(apiTokens.id, row.id));
  }
  return row.name;
}
