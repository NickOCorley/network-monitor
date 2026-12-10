import { config } from "dotenv";
import { defineConfig } from "drizzle-kit";

// Share env with Next.js: .env.local wins over .env.
config({ path: ".env.local", override: true, quiet: true });
config({ path: ".env", quiet: true });

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  casing: "snake_case",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "",
  },
});
