import type { ReactNode } from "react";
import { Panel } from "@/components/bits";
import { codeBlock } from "@/components/log-table";
import { color, s, space } from "@/ui/theme";

const HYPERV = `# On the Hyper-V host, in PowerShell as administrator.
# "Mirror" is the external virtual switch on the spare network port; put this server's VM name in place of <VM name>.
$mirror = Get-VMSystemSwitchExtensionPortFeature -FeatureId 776e0ba7-94a1-41c8-8f28-951f524251b5
$mirror.SettingData.MonitorMode = 2   # the switch's outside port is the mirror's source
Add-VMSwitchExtensionPortFeature -ExternalPort -SwitchName "Mirror" -VMSwitchExtensionFeature $mirror
Add-VMNetworkAdapter -VMName "<VM name>" -SwitchName "Mirror" -Name "Mirror"
Set-VMNetworkAdapter -VMName "<VM name>" -Name "Mirror" -PortMirroring Destination`;

const NETPLAN = `# On the server: bring the new port up without an address, in /etc/netplan/00-installer-config.yaml
# (the name, eth1 here, is the one "ip link" shows), then: sudo netplan apply
    eth1:
      dhcp4: no
      dhcp6: no
      optional: true`;

/** How to let the server see other devices' traffic: a mirror (SPAN) port, and Hyper-V's port mirroring. */
export function MirrorHelp() {
  const step = (n: number, title: string, body: ReactNode) => (
    <div style={{ display: "grid", gridTemplateColumns: "28px 1fr", gap: space.sm, alignItems: "start" }}>
      <span style={{ width: 24, height: 24, borderRadius: 999, background: color.accentSoft, color: color.accentStrong, display: "grid", placeItems: "center", fontWeight: 700, fontSize: "0.82rem" }}>{n}</span>
      <div style={{ ...s.stack(6), minWidth: 0 }}>
        <strong style={{ color: color.ink }}>{title}</strong>
        {body}
      </div>
    </div>
  );
  return (
    <Panel title="Seeing other devices' traffic">
      <div style={{ ...s.stack(space.md), color: color.text }}>
        <p style={{ margin: 0 }}>
          A switch only sends the server traffic meant for it, so on its own a capture sees the server&apos;s own conversations plus broadcasts (ARP, DHCP, discovery). To record what other devices send, say
          everything through the firewall, a switch has to copy that traffic to the server.
        </p>
        {step(
          1,
          "On the switch, mirror a port",
          <p style={{ margin: 0 }}>
            Set up port mirroring (Dell calls it a monitor session, Cisco calls it SPAN) with the firewall&apos;s port as the source and a spare port as the destination. The destination port carries only the
            copies, so it needs its own cable to a spare network port on the Hyper-V host.
          </p>,
        )}
        {step(
          2,
          "On the Hyper-V host, pass the copies to the VM",
          <>
            <p style={{ margin: 0 }}>Make an external virtual switch on that spare port (untick &ldquo;Allow management operating system to share this network adapter&rdquo;), then:</p>
            <pre style={codeBlock}>{HYPERV}</pre>
          </>,
        )}
        {step(3, "On the server, bring the new port up", <pre style={codeBlock}>{NETPLAN}</pre>)}
        {step(4, "Here, capture on it", <p style={{ margin: 0 }}>The new interface shows in the list above within a few seconds. Start a capture on it.</p>)}
      </div>
    </Panel>
  );
}
