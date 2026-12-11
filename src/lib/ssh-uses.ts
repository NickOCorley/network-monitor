/**
 * What a device's saved SSH login is used for, by device type. The device page shows the uses that
 * fit the device up front and tucks the rest under "More options", so a Hyper-V host isn't offered
 * switch configuration backups and a switch isn't offered Hyper-V. Pure data: safe in client code.
 */
import type { DeviceKind } from "./kinds";

export type SshUse = "backup" | "hyperv";

export const SSH_USE_LABELS: Record<SshUse, string> = { backup: "Configuration backups", hyperv: "Hyper-V virtual machines" };

/** Network gear whose running configuration is worth keeping. Unknown devices are often gear too. */
const BACKUP_KINDS: DeviceKind[] = ["switch", "router", "firewall", "ap", "unknown"];

type DeviceFacts = { kind: DeviceKind; os?: string | null; sysDescr?: string | null };

/** A Windows server that could be running Hyper-V (or whose OS nothing has reported yet). */
function maybeWindowsServer(d: DeviceFacts): boolean {
  if (d.kind === "hypervisor") return true;
  if (d.kind !== "server") return false;
  const os = `${d.os ?? ""} ${d.sysDescr ?? ""}`.toLowerCase();
  return !os.trim() || os.includes("windows");
}

/**
 * The uses shown up front for this device, in order. A use that is already turned on always counts,
 * so it can be turned off again even if the device's type changed.
 */
export function sshUsesFor(d: DeviceFacts, enabled: Partial<Record<SshUse, boolean>> = {}): { primary: SshUse[]; other: SshUse[] } {
  const fits: Record<SshUse, boolean> = {
    backup: BACKUP_KINDS.includes(d.kind) || Boolean(enabled.backup),
    hyperv: maybeWindowsServer(d) || Boolean(enabled.hyperv),
  };
  const all: SshUse[] = ["hyperv", "backup"];
  return { primary: all.filter((u) => fits[u]), other: all.filter((u) => !fits[u]) };
}

/** Panel title: what SSH does for this device. */
export function sshPanelTitle(primary: SshUse[]): string {
  if (primary.includes("backup") && primary.includes("hyperv")) return "SSH, backups and Hyper-V";
  if (primary.includes("backup")) return "SSH and configuration backups";
  if (primary.includes("hyperv")) return "SSH and Hyper-V";
  return "SSH";
}
