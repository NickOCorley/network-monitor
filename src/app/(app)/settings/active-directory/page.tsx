import type { Metadata } from "next";
import { JobsTable, SectionForm } from "../shared";

export const metadata: Metadata = { title: "Active Directory · Settings" };

export default function ActiveDirectoryPage() {
  return (
    <>
      <SectionForm section="ad" testLabel="Save and test connection" />
      <JobsTable names={["ad"]} title="Sync" />
    </>
  );
}
