/** Choices and limits for packet captures. Pure: the forms (client) and the server both use it. */

/**
 * Interface names dumpcap accepts here (the capture agent checks the same): Linux names, or on
 * Windows Npcap's device names (\Device\NPF_{GUID}).
 */
export const IFACE_RE = /^(?:[A-Za-z0-9._:@-]{1,32}|\\Device\\NPF_(?:\{[0-9A-Fa-f-]{36}\}|Loopback))$/;

/**
 * The portal's own internal network: Docker's bridges and container links, loopback, and "any"
 * (which includes them), and on Windows Npcap's loopback adapter. Captures can't record these: they carry the portal's database traffic,
 * with password hashes and encrypted settings, which every portal user could then read.
 */
export const isInternalIface = (name: string) => name === "any" || name === "lo" || /^(docker\d*|br-|veth)/.test(name) || /^\\Device\\NPF_Loopback$/i.test(name);

export const SNAPLEN_OPTIONS = [
  { value: "128", label: "Headers only (128 bytes)", hint: "Who talked to whom, ports, flags and timing. The smallest: roughly a tenth of full packets on busy links." },
  { value: "512", label: "Headers and the start of the data (512 bytes)", hint: "Also DNS names, DHCP, the server name in HTTPS, and HTTP requests. About a third of full packets." },
  { value: "0", label: "Whole packets", hint: "Everything, for following unencrypted conversations. Uses the most space." },
] as const;

export const snaplenLabel = (n: number) => (n === 0 ? "Whole packets" : n <= 128 ? `Headers (${n} bytes)` : `First ${n} bytes`);

/** How much of the capture the explorer reads at once. */
export const SPAN_OPTIONS = [
  { value: "60", label: "1 minute" },
  { value: "300", label: "5 minutes" },
  { value: "900", label: "15 minutes" },
  { value: "3600", label: "1 hour" },
  { value: "21600", label: "6 hours" },
  { value: "86400", label: "24 hours" },
] as const;
export const DEFAULT_SPAN = 300;

/** Display filters (Wireshark syntax) offered as examples. */
export const DISPLAY_FILTER_EXAMPLES = [
  { filter: "dns", label: "DNS lookups" },
  { filter: "dhcp", label: "DHCP" },
  { filter: "arp", label: "ARP" },
  { filter: "icmp", label: "Ping (ICMP)" },
  { filter: "tcp.flags.syn == 1 && tcp.flags.ack == 0", label: "New TCP connections" },
  { filter: "tcp.flags.reset == 1", label: "Connections refused or reset" },
  { filter: "tcp.analysis.flags && !tcp.analysis.window_update", label: "TCP problems (retransmissions, lost segments)" },
  { filter: "tls.handshake.type == 1", label: "HTTPS connections (with server names)" },
  { filter: "http.request", label: "HTTP requests" },
  { filter: "ip.addr == 10.0.0.1", label: "One address (change it)" },
] as const;

/** Capture filters (BPF, as in tcpdump) offered as examples. */
export const CAPTURE_FILTER_EXAMPLES = [
  { filter: "", label: "Everything" },
  { filter: "not port 22", label: "Everything but SSH (your own session to the server)" },
  { filter: "host 10.0.0.1", label: "One device (change the address)" },
  { filter: "net 10.0.0.0/24", label: "One subnet" },
  { filter: "port 53 or port 67 or port 68", label: "DNS and DHCP only" },
  { filter: "not port 443", label: "Leave out HTTPS (encrypted anyway, and the bulk of the data)" },
] as const;

/**
 * Days a storage budget lasts at a given rate (bytes per day), for the "will 14 days fit?" hint.
 * null when there's nothing to go on yet.
 */
export function daysThatFit(budgetBytes: number, bytesPerDay: number): number | null {
  if (!(bytesPerDay > 0)) return null;
  return budgetBytes / bytesPerDay;
}
