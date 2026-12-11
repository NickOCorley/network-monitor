"use client";

import { useTransition } from "react";
import { checkForUpdates, installUpdate } from "@/app/(app)/actions";
import { Button } from "@/components/interactive";
import { useConfirm } from "@/ui/dialog";
import { useToast } from "@/ui/toast";

export function CheckForUpdates() {
  const [pending, start] = useTransition();
  const toast = useToast();
  return (
    <Button
      variant="secondary"
      style={{ minHeight: 38, padding: "6px 14px", fontSize: "0.88rem" }}
      pending={pending}
      onClick={() =>
        start(async () => {
          const r = await checkForUpdates();
          toast({ tone: r?.error ? "bad" : "info", message: r?.error ?? r?.ok ?? "" });
        })
      }
    >
      Check now
    </Button>
  );
}

export function InstallUpdate({ version }: { version: string }) {
  const [pending, start] = useTransition();
  const [confirm, dialog] = useConfirm();
  const toast = useToast();
  return (
    <>
      <Button
        pending={pending}
        onClick={async () => {
          const ok = await confirm({
            title: `Install ${version} now?`,
            detail: "The database is backed up, then the portal restarts with the new version (usually under a minute). Monitoring pauses while it restarts. If the new version doesn't start, the current one is put back.",
            confirmLabel: `Install ${version}`,
          });
          if (!ok) return;
          start(async () => {
            const r = await installUpdate(version);
            toast({ tone: r?.error ? "bad" : "info", message: r?.error ?? r?.ok ?? "", duration: 10_000 });
          });
        }}
      >
        Install {version} now
      </Button>
      {dialog}
    </>
  );
}
