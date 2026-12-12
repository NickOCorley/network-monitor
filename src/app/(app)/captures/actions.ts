"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { captures } from "@/db/schema";
import { requireUser } from "@/lib/auth";
import { IFACE_RE, SNAPLEN_OPTIONS, isInternalIface } from "@/lib/capture-options";
import { readAgentStatus, writeControl } from "@/lib/capture/store";
import { logEvent } from "@/poller/inventory";
import type { FormState } from "../actions";

const field = (fd: FormData, name: string) => String(fd.get(name) ?? "").trim();

function refresh(id?: number) {
  revalidatePath("/captures");
  if (id) revalidatePath(`/captures/${id}`);
}

/** Waits up to 6 s for the capture service to start (or refuse) the capture: dumpcap checks the interface and filter. */
async function outcome(id: number): Promise<{ ok: boolean; message: string }> {
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const { status, live } = await readAgentStatus();
    if (!live) return { ok: false, message: "Saved, but the capture service isn't running, so nothing is recorded yet." };
    const st = status?.captures[id];
    if (st?.error) return { ok: false, message: st.error.replace(/^dumpcap:\s*/, "") };
    if (st?.running && i >= 3) return { ok: true, message: "Recording." };
  }
  return { ok: true, message: "Saved. The capture service is starting it." };
}

/** Add (no id) or change a capture. Changing the interface, filter or packet size starts a new file. */
export async function saveCapture(_: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const values = Object.fromEntries([...fd.entries()].filter(([k, v]) => typeof v === "string" && !k.startsWith("$")).map(([k, v]) => [k, String(v)]));
  const id = Number(field(fd, "id")) || null;
  const name = field(fd, "name").replace(/\s+/g, " ").slice(0, 60);
  const iface = field(fd, "iface");
  const filter = field(fd, "filter").replace(/\s+/g, " ");
  const snaplen = Number(field(fd, "snaplen"));
  const fieldErrors: Record<string, string> = {};
  if (!name) fieldErrors.name = "Name it after what it watches, like “Firewall uplink”.";
  if (!IFACE_RE.test(iface)) fieldErrors.iface = "Pick an interface.";
  else if (isInternalIface(iface)) fieldErrors.iface = "That's the portal's own internal network. Recording it would capture its database traffic, password hashes included, so it isn't allowed.";
  if (filter.length > 500) fieldErrors.filter = "At most 500 characters.";
  if (!SNAPLEN_OPTIONS.some((o) => Number(o.value) === snaplen)) fieldErrors.snaplen = "Pick how much of each packet to keep.";
  if (Object.keys(fieldErrors).length) return { fieldErrors, values };

  let saved: number;
  if (id) {
    const [row] = await db().update(captures).set({ name, iface, filter, snaplen }).where(eq(captures.id, id)).returning({ id: captures.id });
    if (!row) return { error: "That capture was deleted.", values };
    saved = row.id;
  } else {
    const [row] = await db().insert(captures).values({ name, iface, filter, snaplen, createdBy: user.username }).returning({ id: captures.id });
    saved = row!.id;
    await logEvent({ label: user.username, type: "access", message: `Packet capture "${name}" started by ${user.username} on ${iface}${filter ? ` (${filter})` : ""}`, href: `/captures/${saved}` });
  }
  await writeControl();
  const r = await outcome(saved);
  refresh(saved);
  return r.ok ? { ok: `${id ? "Saved" : "Started"} “${name}”. ${r.message}` } : { ok: `Saved “${name}”.`, error: r.message, values: id ? undefined : values };
}

export async function setCaptureEnabled(id: number, enabled: boolean): Promise<{ ok: boolean; message: string }> {
  const user = await requireUser();
  const [row] = await db().update(captures).set({ enabled }).where(eq(captures.id, id)).returning({ name: captures.name, iface: captures.iface });
  if (!row) return { ok: false, message: "That capture was deleted." };
  await logEvent({ label: user.username, type: "access", message: `Packet capture "${row.name}" ${enabled ? "started" : "stopped"} by ${user.username}`, href: `/captures/${id}` });
  await writeControl();
  const r = enabled ? await outcome(id) : { ok: true, message: "Stopped. What it recorded is kept." };
  refresh(id);
  return r;
}

/** Deletes the capture and, through the capture service, all its files. */
export async function deleteCapture(id: number): Promise<void> {
  const user = await requireUser();
  const [row] = await db().delete(captures).where(eq(captures.id, id)).returning({ name: captures.name });
  if (row) await logEvent({ label: user.username, type: "access", message: `Packet capture "${row.name}" and its files deleted by ${user.username}` });
  await writeControl();
  refresh(id);
}
