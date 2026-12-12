/** Display helpers shared by pages and client components. */

export const SCAN_INTERVALS = [5, 15, 30, 60, 240, 1440] as const;

export function intervalLabel(min: number): string {
  if (min < 60) return `Every ${min} min`;
  if (min === 60) return "Hourly";
  if (min < 1440) return `Every ${min / 60} hours`;
  return "Daily";
}

export function timeAgo(d: Date | string | null | undefined, now = Date.now()): string {
  if (!d) return "never";
  const t = typeof d === "string" ? new Date(d).getTime() : d.getTime();
  const s = Math.round((now - t) / 1000);
  if (s < 0) return "just now";
  if (s < 45) return "just now";
  if (s < 90) return "1 min ago";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  const days = Math.round(h / 24);
  return `${days} days ago`;
}

export function duration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return "—";
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}

/** Storage sizes in powers of 1024 with the familiar labels, the way NAS and OS screens show them. */
export function bytes(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let i = 0;
  let n = v;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : Number(n.toFixed(n >= 10 ? 1 : 2))} ${units[i]}`;
}

export function bps(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  const units = ["bps", "Kbps", "Mbps", "Gbps", "Tbps"];
  let i = 0;
  let n = v;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : Number(n.toFixed(1))} ${units[i]}`;
}

export function speed(mbps: number | null | undefined): string {
  if (!mbps) return "—";
  return mbps >= 1000 ? `${mbps / 1000} Gbps` : `${mbps} Mbps`;
}

export function ms(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  return v < 10 ? `${Number(v.toFixed(1))} ms` : `${Math.round(v)} ms`;
}

export const kindLabels: Record<string, string> = {
  server: "Server",
  vm: "Virtual machine",
  hypervisor: "Hyper-V host",
  workstation: "Workstation",
  firewall: "Firewall",
  router: "Router / gateway",
  switch: "Switch",
  ap: "Access point",
  storage: "Storage",
  ups: "UPS",
  printer: "Printer",
  phone: "Phone",
  iot: "IoT / other",
  unknown: "Unknown",
};

export const sourceLabels: Record<string, string> = {
  scan: "Scan",
  manual: "Manual",
  ad: "AD",
  unifi: "UniFi",
  snmp: "SNMP",
  hyperv: "Hyper-V",
};
