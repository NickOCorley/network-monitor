import type { Metadata } from "next";
import { JobsTable, SectionForm } from "../shared";

export const metadata: Metadata = { title: "Network and DNS · Settings" };

export default function NetworkPage() {
  return (
    <>
      <SectionForm section="network" />
      <JobsTable names={["scan", "identify", "oui", "ping"]} title="Jobs that use these" />
    </>
  );
}
