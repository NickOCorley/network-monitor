/** Reading a capture request's query: which capture, which stretch of time, which display filter. */
import "server-only";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { captures } from "@/db/schema";

export const MAX_FILTER = 1000;

export async function captureById(raw: string) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) return null;
  return (await db().select().from(captures).where(eq(captures.id, id)).limit(1))[0] ?? null;
}

/** from/to in ms since 1970; null unless they make a window no longer than maxMs. */
export function windowOf(q: URLSearchParams, maxMs: number): { from: Date; to: Date } | null {
  const from = Number(q.get("from"));
  const to = Number(q.get("to"));
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || to - from > maxMs || from < 0) return null;
  return { from: new Date(from), to: new Date(to) };
}

export const filterOf = (q: URLSearchParams) => (q.get("filter") ?? "").replace(/[\r\n]+/g, " ").trim();
