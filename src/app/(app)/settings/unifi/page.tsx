import type { Metadata } from "next";
import { JobsTable, SectionForm } from "../shared";

export const metadata: Metadata = { title: "UniFi · Settings" };

export default function UnifiPage() {
  return (
    <>
      <SectionForm section="unifi" testLabel="Save and test connection" />
      <JobsTable names={["unifi"]} title="Sync" />
    </>
  );
}
