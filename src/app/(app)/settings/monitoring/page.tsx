import type { Metadata } from "next";
import { JobsTable, SectionForm } from "../shared";

export const metadata: Metadata = { title: "Checks and history · Settings" };

export default function MonitoringPage() {
  return (
    <>
      <SectionForm section="monitoring" />
      <JobsTable names={["ping", "snmp-poll", "snmp-tables", "prune"]} title="Jobs that use these" />
    </>
  );
}
