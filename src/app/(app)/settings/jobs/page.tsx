import type { Metadata } from "next";
import { AutoRefresh } from "@/components/auto-refresh";
import { JOB_NAMES } from "@/lib/job-defs";
import { JobsTable } from "../shared";

export const metadata: Metadata = { title: "Background jobs · Settings" };

export default function JobsPage() {
  return (
    <>
      <AutoRefresh seconds={15} />
      <JobsTable names={JOB_NAMES} fold={false} />
    </>
  );
}
