import type { ReactNode } from "react";
import { Page, PageHead } from "@/components/bits";
import { requireUser } from "@/lib/auth";
import { ShowAbove, ShowBelow } from "@/ui/components";
import { breakpoint, s, space } from "@/ui/theme";
import { SettingsNav } from "./settings-nav";
import { sectionStatuses } from "./shared";

/** Sidebar of sections on wide screens, a pill row above the content on narrow ones. */
export default async function SettingsLayout({ children }: { children: ReactNode }) {
  await requireUser();
  const statuses = await sectionStatuses();
  return (
    <Page>
      <PageHead title="Settings" intro="Connections, credentials and timing. Changes apply within a few seconds, no restart needed. Passwords and keys are stored encrypted." />
      <div style={{ display: "flex", alignItems: "flex-start" }}>
        <ShowAbove px={breakpoint.nav} style={{ flex: "none", width: 292, position: "sticky", top: 88 }}>
          <div style={{ padding: "3px 28px 3px 3px" }}>
            <SettingsNav variant="side" statuses={statuses} />
          </div>
        </ShowAbove>
        <div style={{ flex: 1, minWidth: 0, ...s.stack(space.lg) }}>
          <ShowBelow px={breakpoint.nav}>
            <SettingsNav variant="strip" statuses={statuses} />
          </ShowBelow>
          {children}
        </div>
      </div>
    </Page>
  );
}
