import type { Metadata } from "next";
import Link from "next/link";
import { Panel } from "@/components/bits";
import { readAgentStatus } from "@/lib/capture/store";
import { config } from "@/lib/config";
import { bytes } from "@/lib/format";
import { Notice } from "@/ui/notice";
import { color, s, space } from "@/ui/theme";
import { JobsTable, SectionForm } from "../shared";

export const metadata: Metadata = { title: "Packet capture · Settings" };

export default async function CaptureSettingsPage() {
  const { status, live } = await readAgentStatus();
  const disk = status?.disk;
  return (
    <>
      <SectionForm section="capture" />
      <Panel title="Storage">
        <div style={{ ...s.stack(space.sm), color: color.text }}>
          {!live ? (
            <Notice tone="warn" title="The capture service isn't running">
              Captures are recorded by a separate service on the server, added in this version. Run the installer again from your PC (deploy\deploy.ps1) to add it.
            </Notice>
          ) : null}
          {disk ? (
            <p style={{ margin: 0 }}>
              Captures use <strong style={{ color: color.ink }}>{bytes(status?.usedBytes ?? 0)}</strong> of the {bytes(config.capture.maxBytes)} allowed. The disk has {bytes(disk.free)} free of {bytes(disk.total)} (
              {Math.round((disk.free / disk.total) * 100)}%).
            </p>
          ) : null}
          <p style={{ margin: 0 }}>
            Whichever limit comes first applies: files older than {config.capture.keepDays} days go, and so do the oldest files once the captures pass {bytes(config.capture.maxBytes)} or the disk gets under 10% free. Each
            capture&apos;s page estimates how many days actually fit at its current rate. See <Link href="/captures">Captures</Link>.
          </p>
        </div>
      </Panel>
      <JobsTable names={["capture"]} title="Capture service" />
    </>
  );
}
