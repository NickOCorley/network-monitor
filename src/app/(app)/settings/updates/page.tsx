import type { Metadata } from "next";
import { AutoRefresh } from "@/components/auto-refresh";
import { Facts, Panel } from "@/components/bits";
import { config } from "@/lib/config";
import { onWindows } from "@/lib/host";
import { timeAgo } from "@/lib/format";
import { readInstalling, readResult, readStatus } from "@/lib/updates";
import { APP_BUILT_AT, APP_COMMIT, APP_VERSION, compareVersions } from "@/lib/version";
import { Badge } from "@/ui/components";
import { Notice } from "@/ui/notice";
import { font, s, space } from "@/ui/theme";
import { JobsTable, SectionForm } from "../shared";
import { CheckForUpdates, InstallUpdate } from "./update-buttons";

export const metadata: Metadata = { title: "Updates · Settings" };

export default async function UpdatesPage() {
  const [status, result, installing] = await Promise.all([readStatus(), readResult(), readInstalling()]);
  const now = Date.now();
  const newer = status?.latest && compareVersions(status.latest, APP_VERSION) > 0 ? status.latest : null;
  const code = { fontFamily: font.mono, fontSize: "0.85rem" };

  return (
    <>
      <AutoRefresh seconds={installing ? 5 : 30} />
      <Panel title="Version" actions={status ? <CheckForUpdates /> : null}>
        <div style={s.stack(space.md)}>
          {installing ? (
            <Notice tone="info" title={`Installing ${installing.to}`}>
              Started {timeAgo(new Date(installing.startedAt), now)}. The portal restarts on its own; this page reloads when it&apos;s back.
            </Notice>
          ) : null}
          {result && !installing && Date.now() - new Date(result.at).getTime() < 7 * 86400_000 ? (
            <Notice tone={result.ok ? "ok" : "bad"} title={result.ok ? `Updated to ${result.to}` : `Update to ${result.to} failed`}>
              {result.message} ({timeAgo(new Date(result.at), now)})
              {result.backup ? (
                <>
                  {" "}
                  Database backup: <span style={code}>{result.backup}</span>
                </>
              ) : null}
            </Notice>
          ) : null}
          <Facts
            items={[
              ["Installed", <span key="v" style={s.row(space.sm)}>
                <span style={code}>{APP_VERSION}</span>
                {status && !newer ? <Badge tone="ok">Up to date</Badge> : null}
              </span>],
              ["Newest", newer ? <span key="n" style={s.row(space.sm)}>
                <span style={code}>{newer}</span>
                <Badge tone="accent">Available</Badge>
              </span> : status?.latest ?? null],
              ["Last checked", status?.checkedAt ? timeAgo(new Date(status.checkedAt), now) : null],
              ["Check problem", status?.error ?? null],
              [onWindows ? "Source" : "Image", status?.image ? <span key="i" style={{ ...code, overflowWrap: "anywhere" }}>{status.image}</span> : null],
              ["Build", APP_COMMIT ? `${APP_COMMIT.slice(0, 7)}${APP_BUILT_AT ? `, built ${new Date(APP_BUILT_AT).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : ""}` : null],
            ]}
          />
          {newer && !installing ? (
            <div style={s.row(space.md)}>
              <InstallUpdate version={newer} />
              <span style={s.small}>
                {config.updates.auto ? `Or wait: it installs automatically at ${String(config.updates.hour).padStart(2, "0")}:00.` : "The database is backed up first."}
              </span>
            </div>
          ) : null}
          {!status ? (
            <Notice tone="info" title="Updates are installed by hand here">
              This copy wasn&apos;t installed with the updater ({onWindows ? "deploy/windows/install.ps1" : "deploy/install.sh"}), so it can&apos;t update itself. On a server installed with the script, new versions are found and installed from this page.
            </Notice>
          ) : null}
        </div>
      </Panel>
      {status ? <SectionForm section="updates" /> : null}
      {status ? <JobsTable names={["updates"]} title="Job" /> : null}
    </>
  );
}
