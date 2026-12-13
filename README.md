# Slice Network Monitor

Self-hosted network monitor for the LAN. It runs in Docker on an Ubuntu VM, or as Windows services
on a Windows server, and serves a web portal over HTTPS on port 8080. Everything stays on your
network: the database is a local Postgres (a container on Ubuntu, a service on Windows), and nothing
calls out to the internet.

## What it does

| | |
|---|---|
| **Subnet sweeps** | Each subnet you add is swept on its own schedule (5 min to daily). Every address gets an ICMP ping, then a TCP check on 445/3389/22/443/80 for hosts that drop ping (Windows Firewall does by default). New responders become devices, named by reverse DNS. |
| **Uptime** | Every monitored device is checked every 60 s. After 2 missed checks it's marked down and an event is logged. Response-time history is kept with 24 h / 7 d charts. |
| **Active Directory** | Imports enabled computer accounts (servers by default) over LDAP(S), resolves them in DNS, and records OS and last logon. Servers you add to the domain show up on their own. Ones you delete or disable are flagged. Optional portal sign-in with domain accounts, limited to a group. |
| **SNMP** | You add credential profiles (v1/v2c/v3). Discovery tries them on every device. Devices that answer get system info and uptime (reboots are logged), interfaces with in/out traffic charts, and for switches the MAC table, so each device shows the switch port it's plugged into. Router/firewall ARP tables fill in MACs across subnets. Good for the Sophos firewall and the managed switches. |
| **UniFi** | Imports APs, switches and gateways (model, firmware, state, client count) from the controller. Clients are matched to known devices to fill in MACs, names and which AP or switch port they're on. |
| **Identification** | Finds each device's MAC address (NetBIOS for Windows hosts and Hyper-V VMs on any subnet, the router's ARP table over SNMP, UniFi, or the VM's own ARP table in LAN mode), names the vendor from the IEEE registry (downloaded weekly, 54,000+ prefixes), and guesses the type from it: Hyper-V/VMware → VM, Synology/QNAP → storage, Brother/Ricoh → printer, Espressif/Hikvision → IoT, and so on. Randomized phone MACs are labeled as such. |
| **Service checks** | HTTP(S) status and page text, TCP ports, DNS answers, and an LDAP bind to each domain controller, every 30 s to 15 min. TLS certificates on 443, 636 and 3389 (and every HTTPS check) are read daily, with warnings 30, 14 and 7 days before they expire. |
| **Ports and health** | Alerts for watched switch ports going down, flapping, busy, or with errors and discards. UPS (battery, runtime, load) and printer (toner, paper, jams) readings over SNMP. Configuration backups over SSH, with a diff when the configuration changes. |
| **IPAM** | Subnet use with an address map, the next free addresses (with a check that nothing answers), IP and MAC history for a year, and IP conflict alerts. |
| **Syslog and traps** | Devices can send syslog (UDP 514) and SNMP traps (UDP 162) to the server. They're kept 14 days and shown per device, and serious ones become events. |
| **Packet capture** | Continuous captures on the server's network ports, kept up to 14 days. Look through them in the browser the way Wireshark does: display filters, the packet tree and bytes, Follow TCP/UDP Stream, protocol, conversation and endpoint statistics. Download any stretch (filtered or not) as a `.pcapng` for Wireshark. |
| **Reports** | Uptime and SLA reports per device, service check and the internet connection, for any of the last 12 months, as CSV or printed to PDF. |
| **Tools and tags** | Ping, trace route, port test and Wake-on-LAN from a device's page. Tags filter the device list, reports and notifications. |
| **Notifications and API** | Email and webhooks (Teams, Slack, ntfy), filtered by event type, device type and tag. Prometheus metrics at `/api/metrics` and a read-only JSON API, with tokens. |
| **Inventory hygiene** | Every device shows which sources found it. There's a "not seen in 14+ days" filter, a one-click cleanup, and an optional `AUTO_REMOVE_DAYS`. |

Hyper-V VMs are recognized by their MAC prefix (00:15:5D) and show as *Virtual machine*. A device
type you set by hand is never overwritten.

## Deploy on the Ubuntu VM

One command, from your PC in this repository (it installs over SSH, and works while the repository
is private):

```powershell
.\deploy\deploy.ps1 you@server
```

or on the server itself, once releases can be downloaded without signing in:

```bash
curl -fsSL https://github.com/NickOCorley/network-monitor/releases/latest/download/install.sh | sudo bash
```

It installs Docker if needed, generates the server's own secrets, starts the newest release and sets
up automatic updates. Then open the address it prints and create the admin account with the setup
code it printed. Details, options and publishing a release: [deploy/README.md](deploy/README.md).

## Deploy on Windows

On Windows Server 2016 or later (or Windows 10/11), in PowerShell as administrator:

```powershell
irm https://github.com/NickOCorley/network-monitor/releases/latest/download/install.ps1 -OutFile $env:TEMP\nm-install.ps1
powershell -ExecutionPolicy Bypass -File $env:TEMP\nm-install.ps1
```

It installs PostgreSQL and the portal as Windows services (no Docker), generates the server's own
secrets, opens the ports in Windows Firewall and sets up automatic updates, then prints the address
and the setup code. It's always on the server's own network, so MAC addresses and vendors work
without extra setup. Packet capture needs Wireshark (with Npcap) on the server. Details:
[deploy/README.md](deploy/README.md#windows).

After that:

1. Under **Settings**, set your DNS servers (your domain controllers), connect Active Directory and
   UniFi (each has a *Save and test connection* button), and add SNMP profiles.
2. Under **Subnets**, add your networks.

There's no `.env` to edit on the server. The database password and the session secret are generated
by the installer as files only root can open (`/opt/network-monitor/secrets`). The port and network
are changed with `sudo network-monitor config`, and everything else, time zone included, is edited in
the portal and applies within a few seconds. Saved passwords and API keys are encrypted with a key
derived from the session secret, so keep `secrets/` with your backups.

### HTTPS

The portal only talks HTTPS. Out of the box it uses a self-signed certificate, so browsers warn the
first time; an `http://` address is redirected to `https://` on the same port. To stop the warning,
install a certificate from your certificate authority (AD CS, for example) or a public one under
**Settings → HTTPS certificate**: PEM files, or a PFX with its password. It takes effect within a
few seconds, without a restart. Details: [deploy/README.md](deploy/README.md#https).

Updates install themselves (Settings → Updates), with a database backup first and an automatic
rollback if the new version doesn't start. See [deploy/README.md](deploy/README.md).

### Network requirements

The VM needs to reach every subnet you monitor. Routed through the Sophos is fine. Allow these
from the VM's IP:

- **ICMP echo**, and TCP 445/3389/22/443/80 (or whatever you set as TCP fallback ports), to monitored hosts.
- **UDP 161** (SNMP) to switches, the firewall and anything else you poll. On the Sophos, enable
  SNMP on the interface the VM reaches, and add the VM as an SNMP manager.
- **LDAPS 636** and **DNS 53** to the domain controllers. Plain LDAP (389) only works if the DCs allow unsigned binds.
- **HTTPS 443** (UniFi OS) or **8443** (self-hosted controller) to the UniFi controller.
- **UDP 137** (NetBIOS) to Windows hosts, for their MAC address and name. Windows answers where
  *File and Printer Sharing* is allowed, which is usual on domain networks.
- **HTTPS 443** out to `standards-oui.ieee.org`, once a week, for the vendor list. Without it the
  built-in list of common vendors is used. It can be turned off under Settings → Network and DNS.

And into the VM, from devices you point at it:

- **UDP 514** (syslog) and **UDP 162** (SNMP traps). Change or turn off the ports with
  `sudo network-monitor config syslog-port <n>|off` and `trap-port <n>|off`.

#### MAC addresses on the VM's own subnets

Behind Docker's NAT the container can't see MAC addresses directly. Windows hosts still report
theirs over NetBIOS, and SNMP on the router covers every subnet it routes. To also read the VM's own
ARP table (Linux servers, printers, cameras and other gear on the same subnets as the VM), run the
portal on the host network (or install with `--lan`):

```bash
sudo network-monitor config network lan
```

The portal keeps its port, and Postgres is published on 127.0.0.1 only.

On Windows servers, ping is blocked by default. The TCP fallback still sees them as up when 445 or
3389 answers. To get real ping times, enable the *File and Printer Sharing (Echo Request - ICMPv4-In)*
firewall rule through Group Policy.

### Packet capture

Captures are recorded by a small `capture` service next to the portal (same image, `node capture.mjs`),
on the host's network with the `NET_RAW` and `NET_ADMIN` capabilities, so it sees the VM's real
interfaces. The portal only reads the files; it tells the service what to record through
`control.json` in the shared `captures` volume. The portal's own internal network (Docker's
bridges, its database traffic) can't be recorded.

**What the VM sees.** On its own, only its own traffic plus broadcasts. To record other devices, mirror
a switch port (a Dell monitor session, Cisco SPAN) to a spare port, cable that to a spare NIC on the
Hyper-V host, and pass it to the VM with Hyper-V port mirroring. The Captures page has the steps and
the PowerShell.

**Storage.** Files are cut every 5 minutes and deleted oldest first when they're older than 14 days,
when all captures together pass 50 GB, or when the disk drops under 10% free, whichever comes first
(Settings → Packet capture). As a guide, 1 Mbit/s of average traffic is about 10.8 GB a day with
whole packets. Keeping only the first 512 bytes of each packet (the default) cuts that to about a
third, and headers only (128 bytes) to about a tenth. So 14 days of a mirrored internet link
averaging 1 Mbit/s needs about 50 GB at 512 bytes. A busier link keeps fewer days unless you raise
the limit and grow the disk. Each capture's page shows its rate and how many days fit.

After updating from a version without captures, run the installer again from your PC
(`deploy\deploy.ps1`): it adds the capture service to the server's compose file.

### Accounts to create

- **AD:** a plain domain user (`svc-netmon`) is enough to read computer objects. For portal sign-in,
  create a group (e.g. *Slice Network Monitor Users*), tick *Let domain users sign in* under Settings → Active
  Directory, and enter the group's DN.
- **UniFi:** create a local admin with the *View Only* role: a local account, not a UI.com cloud
  login, and without two-factor. Under Settings → UniFi, pick what runs the controller. For the
  self-hosted Network Application (the Windows/Linux controller software), the address is usually
  `https://<server>:8443`, and the site ID is the part after `/manage/site/` in the controller's
  address bar (`default` unless you've added sites). UniFi OS consoles also accept an API key
  (*Settings → Control Plane → Integrations*), but a login gives more detail.
- **SNMP:** a read-only v2c community, or better, a v3 user with SHA + AES. Restrict it to the VM's IP on each device.

### Backups

All state is in the `pgdata` volume. `sudo network-monitor backup` saves a dump to
`/opt/network-monitor/backups` (one is also made before every update). Keep a copy of
`/opt/network-monitor/secrets` with it: without the session secret, saved passwords can't be read.
An installed HTTPS certificate and its key are in `/opt/network-monitor/state/app/tls`.

## How it's built

- **Next.js 16 (App Router, TypeScript), Node 24**, `output: "standalone"`, built with the standard
  Overhead Zero Dockerfile (port 8080, non-root), plus HTTPS: `server/https.mjs` is the image's
  entry point. It serves TLS (and redirects plain HTTP) on the port, and runs the standalone
  `server.js` in the same process on a private loopback port behind it. Certificates are managed by
  `src/lib/tls.ts` and the Settings → HTTPS certificate page. UI is the Overhead Zero design system (`src/ui/`,
  copied verbatim; only `theme.ts` is editable), with inline styles only.
- **Settings** are stored in the `settings` table, keyed by the matching environment variable name
  (`src/lib/settings-fields.ts`). Lookup order: portal → environment (development) → default (`src/lib/config.ts`). Secrets are
  AES-256-GCM encrypted (`src/lib/settings-store.ts`).
- **Postgres 17 + Drizzle.** Schema in `src/db/schema.ts`, migrations in `drizzle/`, applied on
  boot by `src/instrumentation.ts`.
- **Poller** (`src/poller/`) runs inside the same Node process, started from `instrumentation.ts`:
  `scheduler.ts` ticks every 5 s and runs whatever is due, or whatever was requested with *Run now*.
  `jobs.ts` holds the jobs. `inventory.ts` is the single place devices are created and merged.
  Clients: `probe.ts` (ping + TCP), `snmp.ts` (net-snmp), `unifi.ts`, `ad.ts` (ldapts), `dns.ts`,
  `netbios.ts` (NBSTAT), `arp.ts` (/proc/net/arp).
- **Vendor lookup:** `src/lib/oui.ts` keeps the IEEE registry (MA-L, MA-M, MA-S) in the
  `oui_vendors` table and in memory. `vendorFromMac` in `src/lib/net.ts` checks a short curated list
  first (it says "Hyper-V" where IEEE says "Microsoft"), then the registry.
- **UI motion:** the design system has no stylesheets, so hover and press states live in
  `src/components/interactive.tsx` (pointer state + CSS transitions, off for reduced-motion users).
- Ping runs busybox `ping` as the non-root user through unprivileged ICMP sockets, which Docker
  allows by default. No extra capabilities are needed.
- **Packet capture:** `server/capture.mjs` runs dumpcap (ring files, 5 minutes each) and applies
  retention. The portal reads the files with tshark, mergecap and editcap (`src/lib/capture/`), at
  most two at a time with time limits, and passes display filters as arguments, never through a shell.
- Health check: `GET /api/oz/health` (includes a database check).

### Development

```bash
npm install
docker run -d --name netmon-dev-db -p 5432:5432 -e POSTGRES_PASSWORD=dev postgres:17-alpine
# .env.local: DATABASE_URL=postgres://postgres:dev@localhost:5432/postgres and SESSION_SECRET (openssl rand -hex 32)
npm run dev                             # http://localhost:8080 (plain HTTP: HTTPS is only in the image)
npm run db:generate                     # after changing src/db/schema.ts
npm run typecheck && npm run build
```

When you run it from Windows for development, the poller uses Windows `ping`. Set `POLLER_ENABLED=false`
if you only want the portal.
