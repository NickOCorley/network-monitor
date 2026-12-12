import type { Metadata } from "next";
import { Panel } from "@/components/bits";
import { LogSetup } from "@/components/log-table";
import { serverAddress } from "@/lib/logs";
import { JobsTable, SectionForm } from "../shared";

export const metadata: Metadata = { title: "Syslog and traps · Settings" };

export default async function LogSettingsPage() {
  return (
    <>
      <SectionForm section="logs" />
      <Panel title="Sending from devices">
        <LogSetup address={await serverAddress()} />
      </Panel>
      <JobsTable names={["logs"]} title="Receiver" />
    </>
  );
}
