import type { Metadata } from "next";
import type { CSSProperties, ReactNode } from "react";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { deviceSsh, devices, virtualMachines } from "@/db/schema";
import { Empty, Panel, TableWrap, td, th } from "@/components/bits";
import { HoverRow, RowLink } from "@/components/interactive";
import { timeAgo } from "@/lib/format";
import { displayName } from "@/poller/inventory";
import { Badge, buttonStyle } from "@/ui/components";
import { color, font, radius, s, space } from "@/ui/theme";
import { JobsTable } from "../shared";
import { scrollArea } from "@/components/scroll";

export const metadata: Metadata = { title: "Hyper-V hosts · Settings" };

/** Served from public/ (signed-in users only, like every page). */
const SCRIPT_URL = "/scripts/Enable-HyperVMonitoring.ps1";
const SCRIPT_NAME = "Enable-HyperVMonitoring.ps1";

const codeBlock: CSSProperties = {
  fontFamily: font.mono,
  fontSize: "0.82rem",
  lineHeight: 1.55,
  margin: 0,
  padding: "12px 14px",
  background: color.sunken,
  borderRadius: radius.sm,
  overflowX: "auto",
  ...scrollArea,
  whiteSpace: "pre",
  color: color.ink,
};
const inlineCode: CSSProperties = { fontFamily: font.mono, fontSize: "0.85em", background: color.sunken, padding: "1px 6px", borderRadius: 6, overflowWrap: "anywhere" };
const h3: CSSProperties = { ...s.h3, fontSize: "1rem" };

function C({ children }: { children: ReactNode }) {
  return <code style={inlineCode}>{children}</code>;
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li style={{ display: "grid", gridTemplateColumns: "32px 1fr", gap: space.sm }}>
      <span aria-hidden="true" style={{ width: 28, height: 28, borderRadius: "50%", background: color.accentSoft, color: color.accentStrong, fontWeight: 750, display: "grid", placeItems: "center", fontSize: "0.85rem" }}>
        {n}
      </span>
      <div style={{ ...s.stack(space.sm), minWidth: 0 }}>
        <h3 style={h3}>
          <span style={s.srOnly}>Step {n}: </span>
          {title}
        </h3>
        {children}
      </div>
    </li>
  );
}

export default async function HypervPage() {
  const now = Date.now();
  const hosts = await db()
      .select({
        host: devices,
        ssh: deviceSsh,
        vms: sql<number>`(select count(*) from ${virtualMachines} where ${virtualMachines.hostDeviceId} = ${devices.id})::int`,
        running: sql<number>`(select count(*) from ${virtualMachines} where ${virtualMachines.hostDeviceId} = ${devices.id} and ${virtualMachines.state} = 'running')::int`,
      })
      .from(deviceSsh)
      .innerJoin(devices, eq(devices.id, deviceSsh.deviceId))
      .where(eq(deviceSsh.hypervEnabled, true));
  hosts.sort((a, b) => displayName(a.host).localeCompare(displayName(b.host), undefined, { numeric: true }));

  return (
    <>
      <Panel title="Hyper-V hosts" pad={false}>
        <div style={{ padding: "14px 18px 0" }}>
          <p style={s.small}>
            The monitor logs in to each host over SSH every 5 minutes and lists its virtual machines with PowerShell: state, CPU, memory, disks, heartbeat, replication and network addresses. Each VM is matched to a
            device by its MAC or IP address, so a VM&apos;s page shows which host it runs on. To add a host, follow the steps below, then turn it on in the host&apos;s SSH settings.
          </p>
        </div>
        {hosts.length ? (
          <div style={{ paddingTop: 14 }}>
            <TableWrap>
              <thead>
                <tr>
                  <th style={th}>Host</th>
                  <th style={th}>Virtual machines</th>
                  <th style={th}>Last run</th>
                </tr>
              </thead>
              <tbody>
                {hosts.map(({ host, ssh, vms, running }) => (
                  <HoverRow key={host.id}>
                    <td style={td}>
                      <RowLink href={`/devices/${host.id}#vms`}>{displayName(host)}</RowLink>
                      <span style={{ ...s.small, fontSize: "0.8rem", display: "block" }}>
                        {host.ip} · {ssh.username || "no login saved"}
                      </span>
                    </td>
                    <td style={{ ...td, whiteSpace: "nowrap" }}>{vms ? `${running} of ${vms} running` : "None"}</td>
                    <td style={{ ...td, minWidth: 240 }}>
                      {!ssh.lastHypervAt ? (
                        <span style={s.small}>Waiting for the first run</span>
                      ) : ssh.lastHypervOk ? (
                        <>
                          <Badge tone="ok">OK</Badge> <span style={s.small}>{timeAgo(ssh.lastHypervAt, now)}</span>
                        </>
                      ) : (
                        <>
                          <Badge tone="bad">Failed</Badge> <span style={s.small}>{timeAgo(ssh.lastHypervAt, now)}</span>
                          <div style={{ fontSize: "0.85rem", marginTop: 4, color: color.bad, overflowWrap: "anywhere" }}>{ssh.lastHypervMessage}</div>
                        </>
                      )}
                    </td>
                  </HoverRow>
                ))}
              </tbody>
            </TableWrap>
          </div>
        ) : (
          <Empty title="No Hyper-V hosts yet">Follow the steps below on a host, then turn on &ldquo;Hyper-V virtual machines&rdquo; in its SSH settings.</Empty>
        )}
      </Panel>

      <Panel title="Setting up a host">
        <ol style={{ listStyle: "none", margin: 0, padding: 0, ...s.stack(space.lg) }}>
          <Step n={1} title="Download the setup script">
            <p style={s.small}>
              It installs and starts the Windows OpenSSH server, opens port 22 in the firewall, makes PowerShell the SSH shell, and creates a <strong>netmon</strong> account in the host&apos;s{" "}
              <strong>Hyper-V Administrators</strong> group, and lets that group use WMI over the network, which the Hyper-V commands need when run through SSH. The account is not an administrator of the server.
              Running it again is safe: every step checks what is already in place.
            </p>
            <div style={{ ...s.row(space.sm), flexWrap: "wrap" }}>
              <a href={SCRIPT_URL} download={SCRIPT_NAME} style={buttonStyle("secondary", { display: "inline-flex" })}>
                Download {SCRIPT_NAME}
              </a>
              <a href={SCRIPT_URL} target="_blank" rel="noopener" style={{ color: color.link, fontWeight: 650, fontSize: "0.92rem" }}>
                Read it first (opens in a new tab)
              </a>
            </div>
          </Step>

          <Step n={2} title="Run it on the host as an administrator">
            <p style={s.small}>
              Copy the script to the host. Open <strong>Windows PowerShell</strong> with &ldquo;Run as administrator&rdquo; in the folder you copied it to, and run the command below. Put in the monitor&apos;s IP address so
              only the monitor can reach SSH, or leave out <C>-MonitorAddress</C> to keep it open to the whole network.
            </p>
            <pre style={codeBlock}>{`powershell.exe -ExecutionPolicy Bypass -File .\\${SCRIPT_NAME} -MonitorAddress <monitor IP>`}</pre>
            <p style={s.small}>
              At the end it prints the username, a generated password (shown only once), and the host&apos;s SSH key fingerprints. <C>-ExecutionPolicy Bypass</C> is needed because Windows blocks scripts downloaded from a
              browser; <C>Unblock-File .\{SCRIPT_NAME}</C> does the same once.
            </p>
          </Step>

          <Step n={3} title="Turn it on in the monitor">
            <p style={s.small}>
              Open the host under <strong>Devices</strong>. In its <strong>SSH</strong> panel, enter the username and password, turn on <strong>Hyper-V virtual machines</strong>, and save. The first VM list
              arrives within a few seconds, in the host&apos;s <strong>Virtual machines</strong> panel.
            </p>
          </Step>

          <Step n={4} title="Check the host key">
            <p style={s.small}>
              The monitor saves the host&apos;s SSH key on its first login and refuses a different one afterwards. Compare the fingerprint under <strong>Host key</strong> on the host&apos;s page with the ones the script
              printed: it should be one of them.
            </p>
          </Step>
        </ol>
      </Panel>

      <Panel title="Script options">
        <div style={s.stack(space.md)}>
          <TableWrap>
            <thead>
              <tr>
                <th style={th}>Option</th>
                <th style={th}>What it does</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ["-UserName netmon", "The monitoring account. A local account is created if it doesn't exist. Give DOMAIN\\name or name@domain.com to use an existing domain account instead: it is only added to Hyper-V Administrators."],
                  ["-Password (Read-Host -AsSecureString)", "Password for a new local account. Left out, a 24-character password is generated and shown once."],
                  ["-ResetPassword", "The local account already exists: give it a new password (generated unless -Password is given)."],
                  ["-MonitorAddress 10.0.10.5", "Only accept SSH from these addresses (several allowed, comma separated). Without it the firewall rule is left as it is."],
                  ["-KeepDefaultShell", "Don't make PowerShell the default SSH shell. The monitor works either way."],
                ] as const
              ).map(([opt, what]) => (
                <tr key={opt}>
                  <td style={{ ...td, verticalAlign: "top", whiteSpace: "nowrap" }}>
                    <C>{opt}</C>
                  </td>
                  <td style={{ ...td, fontSize: "0.9rem" }}>{what}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
          <p style={s.small}>
            <strong>Domain accounts</strong> work on every host at once and are the only option on a domain controller. Enter them in the monitor as <C>corp\svc-netmon</C> or <C>svc-netmon@corp.example.com</C>. A{" "}
            <strong>clustered</strong> host only lists the VMs it is running, so add every node; when a VM live-migrates, its new host&apos;s events say it moved there.
          </p>
        </div>
      </Panel>

      <Panel title="What the monitor runs on the host">
        <div style={s.stack(space.md)}>
          <p style={s.small}>
            One read-only PowerShell command per poll, sent as <C>powershell.exe -EncodedCommand</C> so it works whatever the SSH default shell is: <C>Get-VM</C>, each VM&apos;s network adapters, <C>Get-VHD</C> for disk
            sizes and <C>Get-VMSnapshot</C> for checkpoint counts. It never starts, stops or changes anything. Hyper-V Administrators is the narrowest built-in group that can read all of that.
          </p>
          <p style={s.small}>
            IP addresses only appear for VMs whose guest runs Hyper-V integration services (built into current Windows and most Linux distributions). VMs without them are still listed, and matched to devices by MAC address.
          </p>
        </div>
      </Panel>

      <Panel title="Troubleshooting">
        <dl style={{ margin: 0, ...s.stack(space.md) }}>
          {(
            [
              ["“Nothing is accepting SSH connections” or “timed out”", <>The sshd service isn&apos;t running, or the firewall blocks the monitor. Run the script again; if you used <C>-MonitorAddress</C>, check it is the address the monitor connects from.</>],
              ["“Refused the login”", <>Wrong password, or a domain account entered without its domain. Local accounts are just <C>netmon</C>; domain accounts need <C>DOMAIN\name</C>. Run the script with <C>-ResetPassword</C> to get a new password.</>],
              ["“You do not have the required permission”", <>The account isn&apos;t in Hyper-V Administrators. Run the script again with the same <C>-UserName</C>. The change applies from the next poll, no restart needed.</>],
              [
                "In the group but still refused",
                <>
                  The error says the login is in Hyper-V Administrators, yet Hyper-V refuses it (other hosts with the same account work). An SSH login counts as a network logon, so Windows treats its WMI
                  queries as remote, and <C>Get-VM</C> reads server information from the <C>root\cimv2</C> WMI namespace as it connects. Installing Hyper-V normally lets Hyper-V Administrators do that; hardening
                  or a rebuild can remove it. Run the script again on that host: its step 6 adds the permission back (Enable and Remote Enable on <C>root\cimv2</C>, nothing more), and the next poll works. If the
                  monitor&apos;s error mentions WMI, this is the cause.
                </>,
              ],
              ["“The Hyper-V PowerShell module isn’t on this host”", <>Install it with <C>Install-WindowsFeature Hyper-V-PowerShell</C>. It comes with the Hyper-V role but can be left out.</>],
              ["Disk sizes are missing", <>The virtual disks are on an SMB share or Cluster Shared Volume and the login uses a private key, which Windows doesn&apos;t let reach network storage. Use a password login instead.</>],
              ["“The device’s SSH host key has changed”", <>OpenSSH was reinstalled or the server was rebuilt. If that is expected, press Forget next to Host key on the host&apos;s page and compare the new fingerprint with the script&apos;s output.</>],
              ["Installing OpenSSH fails", <>Servers that get updates from WSUS can&apos;t always download optional features. Install it from the Features on Demand ISO, or let the server reach Windows Update once.</>],
            ] as [string, ReactNode][]
          ).map(([q, a]) => (
            <div key={q} style={s.stack(4)}>
              <dt style={{ fontWeight: 650, color: color.ink, fontSize: "0.92rem" }}>{q}</dt>
              <dd style={{ ...s.small, margin: 0 }}>{a}</dd>
            </div>
          ))}
        </dl>
      </Panel>

      <JobsTable names={["hyperv"]} title="Hyper-V job" />
    </>
  );
}
