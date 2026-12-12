"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { apiTokens } from "@/db/schema";
import { createApiToken } from "@/lib/api-tokens";
import { requireUser } from "@/lib/auth";
import { logEvent } from "@/poller/inventory";

export type TokenState = { token?: string; name?: string; error?: string } | null;

export async function createToken(_: TokenState, fd: FormData): Promise<TokenState> {
  const user = await requireUser();
  const name = String(fd.get("name") ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  if (!name) return { error: "Name it after what will use it, like “Prometheus”." };
  const token = await createApiToken(name, user.username);
  await logEvent({ label: user.username, type: "access", message: `API token "${name}" created by ${user.username}` });
  revalidatePath("/settings/api");
  return { token, name };
}

export async function revokeToken(id: number) {
  const user = await requireUser();
  const [row] = await db().delete(apiTokens).where(eq(apiTokens.id, id)).returning({ name: apiTokens.name });
  if (row) await logEvent({ label: user.username, type: "access", message: `API token "${row.name}" revoked by ${user.username}` });
  revalidatePath("/settings/api");
}
