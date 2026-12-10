import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { deviceSsh, devices } from "@/db/schema";
import { Page, PageHead, mono } from "@/components/bits";
import { SshTerminal } from "@/components/ssh-terminal";
import { requireUser } from "@/lib/auth";
import { displayName } from "@/poller/inventory";

type Params = { id: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const id = Number((await params).id);
  const d = Number.isInteger(id) ? (await db().select().from(devices).where(eq(devices.id, id)).limit(1))[0] : undefined;
  return { title: d ? `Terminal · ${displayName(d)}` : "Terminal" };
}

export default async function TerminalPage({ params }: { params: Promise<Params> }) {
  await requireUser();
  const id = Number((await params).id);
  if (!Number.isInteger(id)) notFound();
  const d = (await db().select().from(devices).where(eq(devices.id, id)).limit(1))[0];
  if (!d) notFound();
  if (d.mergedIntoId) redirect(`/devices/${d.mergedIntoId}/terminal`);
  const ssh = (await db().select().from(deviceSsh).where(eq(deviceSsh.deviceId, id)).limit(1))[0];
  const name = displayName(d);
  const hasLogin = Boolean(ssh?.username && (ssh.password || ssh.privateKey));
  return (
    <Page>
      <PageHead
        back={{ href: `/devices/${id}`, label: name }}
        title={`Terminal · ${name}`}
        intro={
          <>
            SSH to <span style={mono}>{d.ip}{ssh && ssh.port !== 22 ? `:${ssh.port}` : ""}</span>
            {hasLogin ? ` as ${ssh!.username}` : ""}. The connection runs from the monitor, and opening and closing it is recorded in the event log.
          </>
        }
      />
      <SshTerminal deviceId={id} label={name} hasLogin={hasLogin} username={ssh?.username ?? ""} />
    </Page>
  );
}
