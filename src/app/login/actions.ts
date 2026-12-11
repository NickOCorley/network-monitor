"use server";

import { redirect } from "next/navigation";
import { checkCredentials, startSession } from "@/lib/auth";

export type LoginState = { error?: string; username?: string } | null;

export async function signIn(_: LoginState, fd: FormData): Promise<LoginState> {
  const username = String(fd.get("username") ?? "").trim();
  const password = String(fd.get("password") ?? "");
  if (!username || !password) return { error: "Enter your user name and password.", username };
  const { user, lockedMinutes } = await checkCredentials(username, password);
  if (lockedMinutes) return { error: `Too many failed attempts for this user name. Try again in ${lockedMinutes} minute${lockedMinutes === 1 ? "" : "s"}.`, username };
  if (!user) return { error: "That user name and password didn't work, or the account isn't allowed to use the monitor.", username };
  await startSession(user);
  redirect("/");
}
