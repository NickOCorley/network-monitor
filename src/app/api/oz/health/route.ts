/**
 * Overhead Zero: standard health endpoint. Polled by the platform's uptime job every
 * 5 minutes AND used as the App Platform health check.
 * COPY THIS FILE VERBATIM to `src/app/api/oz/health/route.ts`.
 * Template version: 2 (v2 adds the `template` field so the platform can spot outdated sites)
 *
 * If the site has a database, add a cheap check (e.g. `select 1`) where marked and return
 * 503 when it fails. Keep the whole handler under ~2 seconds.
 */
import { NextResponse } from "next/server";
import { getSql } from "@/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const checks: Record<string, "ok" | "error"> = {};

  // Optional: database check
  try { await getSql()`select 1`; checks.db = "ok"; } catch { checks.db = "error"; }

  const ok = Object.values(checks).every((c) => c === "ok");
  return NextResponse.json(
    {
      status: ok ? "ok" : "degraded",
      site: process.env.OZ_SITE_ID ?? null,
      version: process.env.APP_VERSION ?? process.env.COMMIT_SHA ?? "unknown",
      template: 2, // integration standard version this site implements. Bump only when re-applying a newer standard.
      time: new Date().toISOString(),
      checks,
    },
    { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } },
  );
}
