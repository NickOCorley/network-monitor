"use server";

import { rm } from "node:fs/promises";
import path from "node:path";
import { count, sql } from "drizzle-orm";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { localUsers } from "@/db/schema";
import { adminExists, markAdminCreated, setupCodeMatches, startSession } from "@/lib/auth";
import { hashPassword, passwordProblem } from "@/lib/passwords";
import { STATE_DIR } from "@/lib/updates";
import { logEvent } from "@/poller/inventory";

export type SetupState = { error?: string; fieldErrors?: Record<string, string>; username?: string } | null;

export async function createAdmin(_: SetupState, fd: FormData): Promise<SetupState> {
  if (await adminExists()) redirect("/login");
  const code = String(fd.get("code") ?? "");
  const username = String(fd.get("username") ?? "").trim();
  const password = String(fd.get("password") ?? "");
  const confirm = String(fd.get("confirm") ?? "");

  const fieldErrors: Record<string, string> = {};
  if (!setupCodeMatches(code)) fieldErrors.code = "That isn't the current setup code. Copy it again from the server's log.";
  if (!/^[A-Za-z0-9._-]{2,32}$/.test(username)) fieldErrors.username = "2–32 letters, numbers, dots, dashes or underscores.";
  const problem = passwordProblem(password, username);
  if (problem) fieldErrors.password = problem;
  else if (password !== confirm) fieldErrors.confirm = "The two passwords don't match.";
  if (Object.keys(fieldErrors).length) {
    // Slow down guessing of the setup code.
    if (fieldErrors.code) await new Promise((r) => setTimeout(r, 1500));
    return { error: "Check the highlighted fields.", fieldErrors, username };
  }

  const hash = await hashPassword(password);
  const created = await db().transaction(async (tx) => {
    // Only the first account can be made here, even if two people submit at once.
    await tx.execute(sql`lock table local_users in exclusive mode`);
    const [row] = await tx.select({ n: count() }).from(localUsers);
    if (row?.n) return false;
    await tx.insert(localUsers).values({ username, passwordHash: hash });
    return true;
  });
  if (!created) redirect("/login");
  markAdminCreated();
  if (STATE_DIR) await rm(path.join(STATE_DIR, "app", "setup-code"), { force: true }).catch(() => {});
  await logEvent({ label: username, type: "access", message: `Admin account "${username}" created on the setup page` });
  await startSession({ username, name: "Administrator", via: "local" });
  redirect("/");
}
