import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { secret } from "@/lib/secrets";
import * as schema from "./schema";

export type Database = PostgresJsDatabase<typeof schema>;

// One pool per process, kept across hot reloads in dev.
const globalForDb = globalThis as unknown as { sql?: postgres.Sql; db?: Database };

/**
 * compose.yaml builds DATABASE_URL by pasting POSTGRES_PASSWORD in as-is, so a password with "%",
 * "@", "/", "#" or similar makes the URL unparseable ("URI malformed"). Percent-encode the user and
 * password when they aren't valid encoded text already; a URL that is properly encoded is left alone.
 */
export function safeDatabaseUrl(url: string): string {
  const start = url.indexOf("://");
  if (start < 0) return url;
  const rest = url.slice(start + 3);
  // The host starts after the last "@" before the path, so a raw "@" in the password is fine too.
  const pathAt = rest.search(/\/[^@]*$/);
  const authority = pathAt >= 0 ? rest.slice(0, pathAt) : rest;
  const at = authority.lastIndexOf("@");
  if (at < 0) return url;
  const userinfo = authority.slice(0, at);
  const colon = userinfo.indexOf(":");
  const parts = colon < 0 ? [userinfo] : [userinfo.slice(0, colon), userinfo.slice(colon + 1)];
  const encode = (s: string) => {
    try {
      decodeURIComponent(s);
      // Already valid; only encode characters that would break parsing.
      return /[@/?#\s]/.test(s) ? encodeURIComponent(decodeURIComponent(s)) : s;
    } catch {
      return encodeURIComponent(s);
    }
  };
  return `${url.slice(0, start + 3)}${parts.map(encode).join(":")}@${rest.slice(at + 1)}`;
}

/**
 * On a server install DATABASE_URL has no password in it: the password is a secret file (see
 * src/lib/secrets.ts). A URL that carries its own password (development, an external database) keeps it.
 */
function hasPassword(url: string): boolean {
  try {
    return new URL(url).password !== "";
  } catch {
    return true;
  }
}

export function getSql(): postgres.Sql {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (!globalForDb.sql) {
    const safe = safeDatabaseUrl(url);
    const password = hasPassword(safe) ? undefined : secret("POSTGRES_PASSWORD");
    globalForDb.sql = postgres(safe, { max: 10, onnotice: () => {}, ...(password ? { password } : {}) });
  }
  return globalForDb.sql;
}

export function db(): Database {
  // casing must match drizzle.config.ts so column names line up with migrations.
  globalForDb.db ??= drizzle(getSql(), { schema, casing: "snake_case" });
  return globalForDb.db;
}

export { schema };
