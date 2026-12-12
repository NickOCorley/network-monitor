/**
 * The "capture" job: keeps control.json in step with the Captures page and the retention settings,
 * and reports how the capture container is doing. It fails (and so logs an event) when captures
 * should be recording and aren't.
 */
import { db } from "@/db";
import { captures } from "@/db/schema";
import { readAgentStatus, writeControl } from "@/lib/capture/store";
import { bytes } from "@/lib/format";

export async function captureJob(): Promise<string> {
  await writeControl();
  const rows = await db().select().from(captures);
  const on = rows.filter((r) => r.enabled);
  const { status, live } = await readAgentStatus();
  if (!live || !status) {
    if (on.length)
      throw new Error(
        "The capture service isn't running, so nothing is being recorded. It's part of the server's setup from this version on: run the installer again from your PC (deploy\\deploy.ps1), or check it with: docker compose ps capture",
      );
    return rows.length ? "No capture is recording" : "No captures set up";
  }
  const broken = on.filter((r) => status.captures[r.id]?.error);
  if (broken.length) throw new Error(broken.map((r) => `${r.name}: ${status.captures[r.id]!.error}`).join(" · "));
  const free = status.disk ? ` · ${Math.round((status.disk.free / status.disk.total) * 100)}% of the disk free` : "";
  if (!on.length) return `No capture is recording · ${bytes(status.usedBytes)} kept${free}`;
  return `Recording ${on.length} capture${on.length === 1 ? "" : "s"} · ${bytes(status.usedBytes)} kept${free}`;
}
