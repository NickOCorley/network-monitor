/** A Hyper-V host's virtual machines, as its last Get-VM over SSH reported them. */
import type { VirtualMachine, VmState } from "@/db/schema";
import { mono, TableWrap, td, th } from "@/components/bits";
import { HoverRow, RowLink } from "@/components/interactive";
import { bytes, duration } from "@/lib/format";
import { ipSortKey, isIPv4 } from "@/lib/net";
import { Badge } from "@/ui/components";
import { color, s } from "@/ui/theme";

type Tone = "ok" | "warn" | "bad" | "neutral" | "accent";

const STATE_LABELS: Record<VmState, string> = { running: "Running", off: "Off", saved: "Saved", paused: "Paused", starting: "Starting", stopping: "Stopping", saving: "Saving", pausing: "Pausing", resuming: "Resuming", other: "Other" };
const STATE_TONES: Record<VmState, Tone> = { running: "ok", off: "neutral", saved: "neutral", paused: "warn", starting: "accent", stopping: "accent", saving: "accent", pausing: "accent", resuming: "accent", other: "warn" };
const ORDER: Record<VmState, number> = { running: 0, starting: 1, resuming: 1, paused: 2, pausing: 2, stopping: 3, saving: 3, saved: 4, off: 5, other: 6 };

/** Words for what Hyper-V reports, when it's something to look at. Null when all is well. */
export function vmProblems(vm: Pick<VirtualMachine, "state" | "stateText" | "status" | "heartbeat" | "replication">): { text: string; tone: Tone }[] {
  const out: { text: string; tone: Tone }[] = [];
  if (/critical$/i.test(vm.stateText)) out.push({ text: "Critical: storage unavailable", tone: "bad" });
  if (vm.status && !/^(operating normally|ok)$/i.test(vm.status)) out.push({ text: vm.status, tone: "warn" });
  if (vm.state === "running" && vm.heartbeat && !/^ok/i.test(vm.heartbeat)) {
    out.push({ text: vm.heartbeat === "NoContact" ? "No guest heartbeat" : vm.heartbeat === "LostCommunication" ? "Guest heartbeat lost" : `Heartbeat: ${vm.heartbeat}`, tone: vm.heartbeat === "NoContact" ? "neutral" : "warn" });
  }
  if (vm.replication && vm.replication !== "NotApplicable" && vm.replication !== "Normal") out.push({ text: `Replication ${vm.replication.toLowerCase()}`, tone: vm.replication === "Critical" ? "bad" : "warn" });
  return out;
}

export function VmStateBadge({ state, stateText }: { state: VmState; stateText: string }) {
  const critical = /critical$/i.test(stateText);
  return <Badge tone={critical ? "bad" : STATE_TONES[state]}>{critical ? `${STATE_LABELS[state]} (critical)` : STATE_LABELS[state]}</Badge>;
}

export function VirtualMachines({ vms, guestNames }: { vms: VirtualMachine[]; guestNames: Map<number, string> }) {
  const sorted = [...vms].sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name, undefined, { numeric: true }));
  const sub = { ...s.small, fontSize: "0.8rem", display: "block" };
  return (
    <TableWrap>
      <thead>
        <tr>
          <th style={th}>State</th>
          <th style={th}>Name</th>
          <th style={th}>CPU</th>
          <th style={th}>Memory</th>
          <th style={th}>Disks</th>
          <th style={th}>Addresses</th>
          <th style={th}>Uptime</th>
        </tr>
      </thead>
      <tbody>
        {sorted.map((vm) => {
          const problems = vmProblems(vm);
          const ips = [...vm.ips].sort((a, b) => Number(isIPv4(b)) - Number(isIPv4(a)) || ipSortKey(a) - ipSortKey(b));
          const guest = vm.guestDeviceId ? guestNames.get(vm.guestDeviceId) : undefined;
          return (
            <HoverRow key={vm.id}>
              <td style={td}>
                <VmStateBadge state={vm.state} stateText={vm.stateText} />
              </td>
              <td style={td}>
                {vm.guestDeviceId ? <RowLink href={`/devices/${vm.guestDeviceId}`}>{vm.name}</RowLink> : <strong style={{ color: color.ink }}>{vm.name}</strong>}
                {guest && guest.toLowerCase() !== vm.name.toLowerCase() ? <span style={sub}>Device: {guest}</span> : null}
                {problems.length ? (
                  <span style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 4 }}>
                    {problems.map((p) => (
                      <Badge key={p.text} tone={p.tone} style={{ fontSize: "0.72rem", padding: "1px 8px" }}>
                        {p.text}
                      </Badge>
                    ))}
                  </span>
                ) : null}
                <span style={sub}>
                  Gen {vm.generation ?? "?"}
                  {vm.version ? ` · v${vm.version}` : ""}
                  {vm.checkpoints ? ` · ${vm.checkpoints} checkpoint${vm.checkpoints === 1 ? "" : "s"}` : ""}
                </span>
              </td>
              <td style={{ ...td, whiteSpace: "nowrap" }}>
                {vm.cpuCount ?? "—"} vCPU
                {vm.cpuUsage !== null ? <span style={sub}>{Math.round(vm.cpuUsage)}% busy</span> : null}
              </td>
              <td style={{ ...td, whiteSpace: "nowrap" }}>
                {vm.memoryAssigned ? bytes(vm.memoryAssigned) : vm.memoryStartup ? <span style={{ color: color.muted }}>{bytes(vm.memoryStartup)}</span> : "—"}
                <span style={sub}>
                  {vm.dynamicMemory ? "Dynamic" : "Static"}
                  {vm.memoryDemand && vm.state === "running" ? ` · demand ${bytes(vm.memoryDemand)}` : ""}
                </span>
              </td>
              <td style={{ ...td, whiteSpace: "nowrap" }}>
                {vm.diskBytes ? bytes(vm.diskBytes) : "—"}
                {vm.diskMaxBytes ? <span style={sub}>of {bytes(vm.diskMaxBytes)}</span> : null}
              </td>
              <td style={td}>
                {ips.length ? (
                  <span style={{ display: "flex", flexDirection: "column" }}>
                    {ips.slice(0, 3).map((ip) => (
                      <span key={ip} style={{ ...mono, fontSize: "0.82rem" }}>
                        {ip}
                      </span>
                    ))}
                    {ips.length > 3 ? <span style={sub}>+{ips.length - 3} more</span> : null}
                  </span>
                ) : (
                  <span style={{ color: color.muted }}>{vm.state === "running" ? "Not reported" : "—"}</span>
                )}
                {vm.switches.length ? <span style={sub}>{vm.switches.join(", ")}</span> : null}
              </td>
              <td style={{ ...td, whiteSpace: "nowrap" }}>{vm.state === "running" ? duration(vm.uptimeSec) : "—"}</td>
            </HoverRow>
          );
        })}
      </tbody>
    </TableWrap>
  );
}
