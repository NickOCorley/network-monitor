/** Downloads one saved configuration as a text file. */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { configBackups, devices } from "@/db/schema";
import { apiUser, json } from "@/lib/api-guard";
import { displayName } from "@/poller/inventory";

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ id: string; backupId: string }> }) {
  const user = await apiUser(req);
  if (user instanceof Response) return user;
  const p = await params;
  const id = Number(p.id);
  const backupId = Number(p.backupId);
  if (!Number.isInteger(id) || !Number.isInteger(backupId)) return json({ error: "Not found." }, 404);
  const row = (
    await db()
      .select({ b: configBackups, d: devices })
      .from(configBackups)
      .innerJoin(devices, eq(devices.id, configBackups.deviceId))
      .where(and(eq(configBackups.id, backupId), eq(configBackups.deviceId, id)))
      .limit(1)
  )[0];
  if (!row) return json({ error: "Not found." }, 404);
  const stamp = row.b.at.toISOString().slice(0, 16).replace("T", "_").replace(":", "");
  const file = `${displayName(row.d).replace(/[^\w.-]+/g, "_")}_${stamp}.txt`;
  return new Response(row.b.content, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="${file}"`, "Cache-Control": "no-store" },
  });
}
