import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "./schema";

export type Database = PostgresJsDatabase<typeof schema>;

// One pool per process, kept across hot reloads in dev.
const globalForDb = globalThis as unknown as { sql?: postgres.Sql; db?: Database };

export function getSql(): postgres.Sql {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  globalForDb.sql ??= postgres(url, { max: 10, onnotice: () => {} });
  return globalForDb.sql;
}

export function db(): Database {
  // casing must match drizzle.config.ts so column names line up with migrations.
  globalForDb.db ??= drizzle(getSql(), { schema, casing: "snake_case" });
  return globalForDb.db;
}

export { schema };
