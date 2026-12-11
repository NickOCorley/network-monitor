/**
 * Hyper-V hosts: lists their virtual machines over SSH.
 *
 * - Windows Server's built-in OpenSSH server runs one PowerShell command (Get-VM and friends). The
 *   login must be in the host's "Hyper-V Administrators" (or Administrators) group.
 * - The script is sent as -EncodedCommand, so it works whether the SSH default shell is cmd.exe or
 *   PowerShell, and answers with one marked line of base64 JSON, so banners and profile output
 *   can't get in the way and VM names keep their accents.
 * - Each VM is matched to a device in the inventory by MAC address, then by IP address, which links
 *   the guest's page to its host.
 */
import { and, eq, inArray, ne, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { deviceSsh, devices, virtualMachines, type VirtualMachine, type VmState } from "@/db/schema";
import { isIPv4, normalizeMac } from "@/lib/net";
import { loadSsh, rememberHostKey, sshExec } from "@/lib/ssh";
import { displayName, logEvent, upsertDevice } from "./inventory";

const SCRIPT = String.raw`
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
function Out-Result($o){$j=ConvertTo-Json -InputObject $o -Depth 5 -Compress;Write-Output ('NMHV:'+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($j)))}
if(-not(Get-Command Get-VM -EA SilentlyContinue)){Out-Result @{error='nomodule'};exit}
try{
$r=foreach($v in @(Get-VM)){
$a=@($v.NetworkAdapters|%{@{mac="$($_.MacAddress)";ips=@($_.IPAddresses|?{$_});sw="$($_.SwitchName)"}})
$d=@($v.HardDrives|?{$_.Path}|%{try{Get-VHD -Path $_.Path}catch{}})
@{id="$($v.VMId)";name="$($v.Name)";state="$($v.State)";status="$($v.Status)";up=[int64]$v.Uptime.TotalSeconds;cpus=$v.ProcessorCount;cpu=$v.CPUUsage;mem=$v.MemoryAssigned;memStart=$v.MemoryStartup;memDemand=$v.MemoryDemand;dyn=$v.DynamicMemoryEnabled;gen=$v.Generation;ver="$($v.Version)";hb="$($v.Heartbeat)";repl="$($v.ReplicationHealth)";cps=@(Get-VMSnapshot -VM $v -EA SilentlyContinue).Count;disk=[int64]($d|Measure-Object FileSize -Sum).Sum;diskMax=[int64]($d|Measure-Object Size -Sum).Sum;adapters=$a;notes="$($v.Notes)"}
}
Out-Result @{host=$env:COMPUTERNAME;vms=@($r)}
}catch{$m="$($_.Exception.Message)";$w=$true;try{$null=Get-CimInstance Win32_OperatingSystem -EA Stop}catch{$w=$false};$me=[Security.Principal.WindowsIdentity]::GetCurrent();Out-Result @{error=$m;wmi=$w;user=$me.Name;hvAdmin=[bool]($me.Groups|?{$_.Value -eq 'S-1-5-32-578'});admin=[bool]($me.Groups|?{$_.Value -eq 'S-1-5-32-544'})}}
`.trim();

/** The command line sent over SSH. PowerShell's -EncodedCommand takes UTF-16LE base64. */
export const HYPERV_COMMAND = `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(SCRIPT, "utf16le").toString("base64")}`;

type RawAdapter = { mac?: string; ips?: string[] | string | null; sw?: string };
type RawVm = {
  id: string;
  name: string;
  state: string;
  status?: string;
  up?: number;
  cpus?: number;
  cpu?: number;
  mem?: number;
  memStart?: number;
  memDemand?: number;
  dyn?: boolean;
  gen?: number;
  ver?: string;
  hb?: string;
  repl?: string;
  cps?: number;
  disk?: number;
  diskMax?: number;
  adapters?: RawAdapter[] | RawAdapter | null;
  notes?: string;
};
/** On failure: who the login ran as, and whether it holds Hyper-V Administrators / Administrators. */
type RawResult = { error?: string; wmi?: boolean; user?: string; hvAdmin?: boolean; admin?: boolean; host?: string; vms?: RawVm[] | RawVm | null };

/** PowerShell 5.1 turns one-element arrays into the element and empty ones into null. */
const list = <T>(v: T[] | T | null | undefined): T[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v : [v]);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Reads the marked line out of whatever the host printed. */
export function parseHypervOutput(stdout: string, stderr: string): RawResult {
  const line = stdout.split(/\r?\n/).find((l) => l.startsWith("NMHV:"));
  if (!line) {
    const why = (stderr || stdout)
      .replace(/#< CLIXML[\s\S]*$/, "")
      .replace(/\s+/g, " ")
      .trim();
    if (/is not recognized|command not found/i.test(why)) throw new Error("PowerShell isn't available through this SSH login. Is this a Windows host?");
    throw new Error(`The host didn't return a VM list${why ? `: ${why.slice(0, 240)}` : "."}`);
  }
  return JSON.parse(Buffer.from(line.slice(5).trim(), "base64").toString("utf8")) as RawResult;
}

/**
 * The host's error, plus what to do about it. For a refusal, the identity the login actually ran
 * as says which: not in the group yet, or in it and refused anyway.
 */
export function explainError(raw: RawResult, username: string): string {
  const error = (raw.error ?? "").trim();
  if (!/permission|access is denied|authoriz/i.test(error)) return error;
  const who = raw.user ? `Logged in as ${raw.user}` : `The login "${username}"`;
  if (raw.hvAdmin === false && !raw.admin) {
    const member = raw.user ?? username;
    return `Hyper-V refused: ${who}, which isn't in this host's Hyper-V Administrators group. Run the setup script on this host (Settings → Hyper-V hosts), or in an elevated PowerShell there: Add-LocalGroupMember -SID S-1-5-32-578 -Member '${member}'`;
  }
  if (raw.hvAdmin && !raw.admin && raw.wmi === false) {
    // The Hyper-V commands read root\cimv2 as they connect, and an SSH login's WMI queries count
    // as remote: without "Remote Enable" there for Hyper-V Administrators, Get-VM is refused.
    return `Hyper-V refused: ${who}, which is in Hyper-V Administrators but isn't allowed to use WMI (root\\cimv2) over the network on this host, and the Hyper-V commands need it. Run the setup script again on this host (Settings → Hyper-V hosts): its step 6 grants Hyper-V Administrators remote WMI access, nothing more.`;
  }
  if (raw.hvAdmin || raw.admin) {
    return `Hyper-V refused: ${who}, which is in ${raw.hvAdmin ? "Hyper-V Administrators" : "Administrators"}, so the group is right but this host's Hyper-V service still refuses it. See "In the group but still refused" under Troubleshooting in Settings → Hyper-V hosts.`;
  }
  return `${error} Add "${username}" to the host's Hyper-V Administrators group (the setup script in Settings → Hyper-V hosts does it).`;
}

/** "RunningCritical" → running, "FastSaved" → saved. */
export function vmState(text: string): VmState {
  const base = text.replace(/Critical$/, "").replace(/^Fast/, "").toLowerCase();
  const known: VmState[] = ["running", "off", "saved", "paused", "starting", "stopping", "saving", "pausing", "resuming"];
  return (known as string[]).includes(base) ? (base as VmState) : "other";
}

/** States a VM rests in; the others are on the way somewhere and aren't worth an event. */
const SETTLED = new Set<VmState>(["running", "off", "saved", "paused"]);
const STATE_WORDS: Record<VmState, string> = { running: "running", off: "off", saved: "saved", paused: "paused", starting: "starting", stopping: "stopping", saving: "saving", pausing: "pausing", resuming: "resuming", other: "in an unknown state" };
const heartbeatOk = (hb: string | null | undefined) => !hb || /^ok/i.test(hb);
const HEARTBEAT_WORDS: Record<string, string> = { LostCommunication: "lost contact with the guest", NoContact: "no contact with the guest", Error: "an error", Paused: "paused" };

type Adapter = { mac: string | null; ips: string[]; sw: string };

function toRow(v: RawVm) {
  const adapters: Adapter[] = list(v.adapters).map((a) => ({
    mac: normalizeMac(a.mac),
    ips: list(a.ips).filter((ip): ip is string => typeof ip === "string" && Boolean(ip) && !/^fe80:/i.test(ip) && !ip.startsWith("169.254.")),
    sw: a.sw ?? "",
  }));
  const state = vmState(v.state ?? "");
  const running = state !== "off" && state !== "saved";
  return {
    adapters,
    values: {
      name: v.name || v.id,
      state,
      stateText: v.state ?? "",
      status: v.status ?? "",
      uptimeSec: running ? num(v.up) : null,
      cpuCount: num(v.cpus),
      cpuUsage: running ? num(v.cpu) : null,
      memoryAssigned: running ? num(v.mem) : null,
      memoryStartup: num(v.memStart),
      memoryDemand: running ? num(v.memDemand) : null,
      dynamicMemory: typeof v.dyn === "boolean" ? v.dyn : null,
      generation: num(v.gen),
      version: v.ver || null,
      heartbeat: running && v.hb ? v.hb : null,
      replication: v.repl || null,
      checkpoints: num(v.cps),
      diskBytes: num(v.disk) || null,
      diskMaxBytes: num(v.diskMax) || null,
      macs: [...new Set(adapters.map((a) => a.mac).filter((m): m is string => Boolean(m)))],
      ips: [...new Set(adapters.flatMap((a) => a.ips))],
      switches: [...new Set(adapters.map((a) => a.sw).filter(Boolean))],
      notes: v.notes ?? "",
    },
  };
}

/** Lists one host's VMs, saves them, links them to inventory devices and logs what changed. */
export async function pollHypervHost(hostId: number): Promise<{ ok: boolean; message: string }> {
  const loaded = await loadSsh(hostId);
  if (!loaded) return { ok: false, message: "Device not found." };
  const { device: host, ssh, login } = loaded;
  const hostName = displayName(host);
  const finish = async (ok: boolean, message: string) => {
    await db().update(deviceSsh).set({ lastHypervAt: new Date(), lastHypervOk: ok, lastHypervMessage: message }).where(eq(deviceSsh.deviceId, hostId));
    if (!ok && ssh?.lastHypervOk !== false) await logEvent({ deviceId: hostId, label: hostName, type: "changed", severity: "warn", message: `Hyper-V VM list failed: ${message}` });
    if (ok && ssh?.lastHypervOk === false) await logEvent({ deviceId: hostId, label: hostName, type: "changed", severity: "ok", message: "Hyper-V VM list is working again" });
    return { ok, message };
  };
  if (!ssh || !login.username || !(login.password || login.privateKey)) return finish(false, "No SSH login is saved for this host.");

  let raw: RawResult;
  try {
    const res = await sshExec({ host: host.ip, port: ssh.port, expectedHostKey: ssh.hostKey, ...login }, HYPERV_COMMAND, 180_000);
    await rememberHostKey(hostId, res.hostKey, ssh.hostKey);
    raw = parseHypervOutput(res.stdout, res.stderr);
  } catch (err) {
    return finish(false, (err as Error).message);
  }
  if (raw.error === "nomodule") return finish(false, "The Hyper-V PowerShell module isn't on this host. Is the Hyper-V role installed?");
  if (raw.error) return finish(false, explainError(raw, login.username));

  const now = new Date();
  const vms = list(raw.vms).filter((v) => v && v.id);
  const before = await db().select().from(virtualMachines).where(eq(virtualMachines.hostDeviceId, hostId));
  const prev = new Map(before.map((v) => [v.vmId, v]));
  const firstRun = !before.length && !ssh.lastHypervAt;

  // Inventory, to link each VM to its device. Merged addresses stand for their main device.
  const inventory = await db().select({ id: devices.id, ip: devices.ip, mac: devices.mac, mergedIntoId: devices.mergedIntoId }).from(devices);
  const main = (d: { id: number; mergedIntoId: number | null }) => d.mergedIntoId ?? d.id;
  const byMac = new Map<string, number>();
  const byIp = new Map<string, number>();
  for (const d of inventory) {
    if (d.mac && (!byMac.has(d.mac) || !d.mergedIntoId)) byMac.set(d.mac, main(d));
    byIp.set(d.ip, main(d));
  }
  const ipOf = new Map(inventory.map((d) => [d.id, d.ip]));

  let linked = 0;
  let running = 0;
  const guests = new Set<number>();
  const say = (message: string, severity: "info" | "ok" | "warn" | "bad" = "info") => logEvent({ deviceId: hostId, label: hostName, type: "changed", severity, message });

  for (const v of vms) {
    const { adapters, values } = toRow(v);
    if (values.state === "running") running++;

    // MAC first (it's the VM's own), then any IPv4 address the guest reports.
    let guestId: number | null = null;
    for (const a of adapters) {
      const id = (a.mac && byMac.get(a.mac)) || a.ips.filter(isIPv4).map((ip) => byIp.get(ip)).find((x) => x !== undefined);
      if (!id || id === hostId) continue;
      guestId = id;
      // Matched by IP: the MAC on that adapter is the device's.
      if (a.mac) for (const ip of a.ips.filter(isIPv4)) if (byIp.get(ip) === id) await upsertDevice(ip, "hyperv", { fill: { mac: a.mac }, addSource: false });
      break;
    }
    if (guestId && !guests.has(guestId)) {
      guests.add(guestId);
      linked++;
      const ip = ipOf.get(guestId);
      if (ip) await upsertDevice(ip, "hyperv", { set: { kind: "vm" } });
    }

    const old = prev.get(v.id);
    prev.delete(v.id);
    const row = { ...values, guestDeviceId: guestId, seenAt: now };
    await db()
      .insert(virtualMachines)
      .values({ ...row, hostDeviceId: hostId, vmId: v.id, firstSeenAt: now })
      .onConflictDoUpdate({ target: [virtualMachines.hostDeviceId, virtualMachines.vmId], set: row });

    await describeChanges(hostId, old, values, v.id, firstRun, say);
  }

  // VMs this host no longer has: deleted, or moved to another host (which says so when it's polled).
  const gone = [...prev.values()];
  if (gone.length) {
    await db().delete(virtualMachines).where(inArray(virtualMachines.id, gone.map((g) => g.id)));
    for (const g of gone) await say(`Virtual machine ${g.name} is no longer on this host (deleted or moved to another host)`, "warn");
  }

  // Host: a Hyper-V host now, unless a person picked its type.
  await upsertDevice(host.ip, "hyperv", { set: { kind: "hypervisor" } });
  await releaseGuests();

  if (firstRun) await say(`Hyper-V: found ${vms.length} virtual machine${vms.length === 1 ? "" : "s"} (${running} running, ${linked} matched to devices)`);
  return finish(true, `${vms.length} VM${vms.length === 1 ? "" : "s"} · ${running} running · ${linked} matched to devices`);
}

/** Events for what changed on one VM since the last poll. */
async function describeChanges(hostId: number, old: VirtualMachine | undefined, now: ReturnType<typeof toRow>["values"], vmId: string, firstRun: boolean, say: (m: string, s?: "info" | "ok" | "warn" | "bad") => Promise<void>) {
  const name = now.name;
  if (!old) {
    // Live migration: the same VM still listed on another host we poll. Its row there goes now, so
    // that host doesn't also report it as gone.
    const elsewhere = await db()
      .select({ id: virtualMachines.id, host: devices })
      .from(virtualMachines)
      .innerJoin(devices, eq(virtualMachines.hostDeviceId, devices.id))
      .where(and(eq(virtualMachines.vmId, vmId), ne(virtualMachines.hostDeviceId, hostId)));
    if (elsewhere.length) {
      await db().delete(virtualMachines).where(inArray(virtualMachines.id, elsewhere.map((e) => e.id)));
      await say(`Virtual machine ${name} moved here from ${displayName(elsewhere[0]!.host)}`);
      return;
    }
    if (firstRun) return;
    await say(`New virtual machine ${name} (${STATE_WORDS[now.state]})`);
    return;
  }
  if (old.name !== name) await say(`Virtual machine ${old.name} was renamed to ${name}`);
  if (now.state !== old.state && SETTLED.has(now.state) && (SETTLED.has(old.state) || old.state === "other")) {
    if (now.state === "running") await say(`Virtual machine ${name} is running (was ${STATE_WORDS[old.state]})`, "ok");
    else await say(`Virtual machine ${name} is ${STATE_WORDS[now.state]} (was ${STATE_WORDS[old.state]})`, old.state === "running" ? "warn" : "info");
  } else if (now.state === "running" && old.state === "running" && old.uptimeSec !== null && now.uptimeSec !== null && now.uptimeSec + 120 < old.uptimeSec) {
    await say(`Virtual machine ${name} restarted`, "warn");
  }
  // Heartbeat only matters while it's running, and only when it changes from OK (some guests never had integration services).
  if (now.state === "running" && old.state === "running" && heartbeatOk(old.heartbeat) !== heartbeatOk(now.heartbeat) && old.heartbeat) {
    if (heartbeatOk(now.heartbeat)) await say(`Virtual machine ${name}: guest heartbeat is back`, "ok");
    else await say(`Virtual machine ${name}: guest heartbeat shows ${HEARTBEAT_WORDS[now.heartbeat ?? ""] ?? now.heartbeat}`, "warn");
  }
  const repl = (r: string | null) => (r && r !== "NotApplicable" ? r : null);
  if (repl(old.replication) !== repl(now.replication) && repl(now.replication)) {
    const level = now.replication === "Normal" ? "ok" : now.replication === "Critical" ? "bad" : "warn";
    if (level !== "ok" || repl(old.replication)) await say(`Virtual machine ${name}: replication health is ${now.replication}`, level);
  }
}

/** Devices that are no longer any host's VM lose the Hyper-V tag. Their type is left as it is. */
async function releaseGuests() {
  const linkedIds = (await db().selectDistinct({ id: virtualMachines.guestDeviceId }).from(virtualMachines)).map((r) => r.id).filter((x): x is number => x !== null);
  const hostIds = (await db().select({ id: deviceSsh.deviceId }).from(deviceSsh).where(eq(deviceSsh.hypervEnabled, true))).map((r) => r.id);
  const keep = [...linkedIds, ...hostIds];
  await db()
    .update(devices)
    .set({ sources: sql`array_remove(${devices.sources}, 'hyperv')` })
    .where(and(sql`'hyperv' = any(${devices.sources})`, keep.length ? notInArray(devices.id, keep) : undefined));
}

/** Every host with Hyper-V turned on, two at a time. */
export async function hypervAll(): Promise<string> {
  const rows = await db()
    .select({ id: deviceSsh.deviceId })
    .from(deviceSsh)
    .innerJoin(devices, eq(devices.id, deviceSsh.deviceId))
    .where(and(eq(deviceSsh.hypervEnabled, true), sql`${devices.mergedIntoId} is null`));
  if (!rows.length) return "No Hyper-V hosts are set up";
  let vms = 0;
  let failed = 0;
  const queue = [...rows];
  await Promise.all(
    [0, 1].map(async () => {
      for (let r = queue.shift(); r; r = queue.shift()) {
        const res = await pollHypervHost(r.id).catch((err: Error) => ({ ok: false, message: err.message }));
        if (!res.ok) failed++;
        else vms += Number(res.message.match(/^(\d+)/)?.[1] ?? 0);
      }
    }),
  );
  const parts = [`${rows.length} host${rows.length === 1 ? "" : "s"}`, `${vms} VMs`];
  if (failed) parts.push(`${failed} failed (see each host's page)`);
  if (failed === rows.length) throw new Error(parts.join(" · "));
  return parts.join(" · ");
}
