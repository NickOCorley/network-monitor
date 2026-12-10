/**
 * UniFi Network controller client. Two ways in:
 *  - UNIFI_API_KEY (UniFi OS consoles, Network 9+): the official integration API.
 *  - UNIFI_USERNAME + UNIFI_PASSWORD: the classic API, on UniFi OS or a self-hosted controller.
 *    Gives more detail (which switch port / AP each client is on, firmware).
 * Controllers usually have self-signed certificates, so TLS isn't verified unless UNIFI_VERIFY_TLS=true.
 */
import http from "node:http";
import https from "node:https";
import { config } from "@/lib/config";
import { normalizeMac } from "@/lib/net";

export type UnifiDevice = {
  id: string;
  name: string;
  mac: string | null;
  ip: string | null;
  model: string;
  kind: "ap" | "switch" | "router" | "unknown";
  firmware: string | null;
  state: string;
  clients: number | null;
  uptimeSec: number | null;
};

export type UnifiClient = {
  mac: string | null;
  ip: string | null;
  hostname: string | null;
  vendor: string | null;
  wired: boolean;
  /** MAC of the switch or AP the client is connected to, and the port for wired clients. */
  uplinkMac: string | null;
  uplinkPort: string | null;
  uplinkDeviceId: string | null;
};

type Res = { status: number; body: string; headers: http.IncomingHttpHeaders };

function request(url: string, opts: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Res> {
  const u = new URL(url);
  const lib = u.protocol === "https:" ? https : http;
  const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  return new Promise((resolve, reject) => {
    const req = lib.request(
      u,
      {
        method: opts.method ?? "GET",
        headers: {
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)) } : {}),
          ...opts.headers,
        },
        rejectUnauthorized: config.unifi.verifyTls,
        timeout: 15000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: res.headers }));
      },
    );
    req.on("timeout", () => req.destroy(new Error(`Timed out: ${u.origin}`)));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function json<T>(res: Res, what: string): T {
  if (res.status < 200 || res.status >= 300) throw new Error(`${what}: HTTP ${res.status}`);
  try {
    return JSON.parse(res.body) as T;
  } catch {
    throw new Error(`${what}: response was not JSON`);
  }
}

function kindFrom(typeOrModel: string, features: string[] = []): UnifiDevice["kind"] {
  const t = typeOrModel.toLowerCase();
  if (features.includes("accessPoint") || /^(uap|u6|u7|uk|ual|uwb)/.test(t)) return "ap";
  if (/^(ugw|udm|uxg|ucg|udr|ux|gateway)/.test(t)) return "router";
  if (features.includes("switching") || /^(usw|us|switch)/.test(t)) return "switch";
  return "unknown";
}

/* ------------------------------ API key ------------------------------ */

type Page<T> = { data: T[]; totalCount?: number; count?: number; offset?: number };

async function integrationList<T>(path: string): Promise<T[]> {
  const base = `${config.unifi.url}/proxy/network/integration/v1`;
  const out: T[] = [];
  for (let offset = 0; offset < 10000; ) {
    const res = await request(`${base}${path}${path.includes("?") ? "&" : "?"}offset=${offset}&limit=200`, {
      headers: { "X-API-KEY": config.unifi.apiKey },
    });
    const page = json<Page<T>>(res, `UniFi ${path}`);
    out.push(...page.data);
    offset += page.data.length;
    if (page.data.length === 0 || offset >= (page.totalCount ?? 0)) break;
  }
  return out;
}

async function viaApiKey(): Promise<{ devices: UnifiDevice[]; clients: UnifiClient[] }> {
  type Site = { id: string; name: string; internalReference?: string };
  const sites = await integrationList<Site>("/sites");
  const wanted = config.unifi.site;
  const site = sites.find((s) => s.internalReference === wanted || s.name === wanted || s.id === wanted) ?? sites[0];
  if (!site) throw new Error("UniFi: no sites visible to this API key");

  type D = { id: string; name?: string; model?: string; macAddress?: string; ipAddress?: string; state?: string; features?: string[]; firmwareVersion?: string };
  type C = { id: string; name?: string; type?: string; ipAddress?: string; macAddress?: string; uplinkDeviceId?: string };
  const [rawDevices, rawClients] = await Promise.all([integrationList<D>(`/sites/${site.id}/devices`), integrationList<C>(`/sites/${site.id}/clients`)]);

  const devices: UnifiDevice[] = rawDevices.map((d) => ({
    id: d.id,
    name: d.name ?? d.model ?? d.id,
    mac: normalizeMac(d.macAddress),
    ip: d.ipAddress ?? null,
    model: d.model ?? "",
    kind: kindFrom(d.model ?? "", d.features),
    firmware: d.firmwareVersion ?? null,
    state: (d.state ?? "unknown").toLowerCase(),
    clients: null,
    uptimeSec: null,
  }));
  const counts = new Map<string, number>();
  for (const c of rawClients) if (c.uplinkDeviceId) counts.set(c.uplinkDeviceId, (counts.get(c.uplinkDeviceId) ?? 0) + 1);
  for (const d of devices) d.clients = counts.get(d.id) ?? 0;
  const byId = new Map(devices.map((d) => [d.id, d]));

  const clients: UnifiClient[] = rawClients.map((c) => ({
    mac: normalizeMac(c.macAddress),
    ip: c.ipAddress ?? null,
    hostname: c.name ?? null,
    vendor: null,
    wired: (c.type ?? "").toUpperCase() === "WIRED",
    uplinkMac: c.uplinkDeviceId ? (byId.get(c.uplinkDeviceId)?.mac ?? null) : null,
    uplinkPort: null,
    uplinkDeviceId: c.uplinkDeviceId ?? null,
  }));
  return { devices, clients };
}

/* ------------------------------ Classic login ------------------------------ */

async function viaLogin(): Promise<{ devices: UnifiDevice[]; clients: UnifiClient[] }> {
  const { url, username, password, site } = config.unifi;
  const creds = { username, password, remember: false };

  // UniFi OS (UDM, Cloud Key Gen2+, UCG, self-hosted UniFi OS Server) first, then the classic controller.
  let prefix = "/proxy/network";
  let res = await request(`${url}/api/auth/login`, { method: "POST", body: creds });
  if (res.status === 404 || res.status === 405) {
    prefix = "";
    res = await request(`${url}/api/login`, { method: "POST", body: creds });
  }
  if (res.status < 200 || res.status >= 300) throw new Error(`UniFi login failed: HTTP ${res.status}`);

  const cookie = (res.headers["set-cookie"] ?? []).map((c) => c.split(";")[0]).join("; ");
  const csrf = res.headers["x-csrf-token"];
  const headers: Record<string, string> = { Cookie: cookie, ...(typeof csrf === "string" ? { "X-CSRF-Token": csrf } : {}) };

  type Wrapped<T> = { data: T[] };
  type D = {
    _id: string;
    name?: string;
    mac?: string;
    ip?: string;
    model?: string;
    type?: string;
    version?: string;
    state?: number;
    num_sta?: number;
    uptime?: number;
  };
  type C = { mac?: string; ip?: string; hostname?: string; name?: string; oui?: string; is_wired?: boolean; sw_mac?: string; sw_port?: number; ap_mac?: string };

  const [d, c] = await Promise.all([
    request(`${url}${prefix}/api/s/${encodeURIComponent(site)}/stat/device`, { headers }),
    request(`${url}${prefix}/api/s/${encodeURIComponent(site)}/stat/sta`, { headers }),
  ]);
  const rawDevices = json<Wrapped<D>>(d, "UniFi devices").data;
  const rawClients = json<Wrapped<C>>(c, "UniFi clients").data;

  // Best effort: end the session so logins don't pile up on the controller.
  request(`${url}${prefix === "" ? "/api/logout" : "/api/auth/logout"}`, { method: "POST", headers }).catch(() => {});

  const states: Record<number, string> = { 0: "offline", 1: "online", 2: "pending adoption", 4: "upgrading", 5: "provisioning", 6: "heartbeat missed" };
  const devices: UnifiDevice[] = rawDevices.map((x) => ({
    id: x._id,
    name: x.name ?? x.model ?? x._id,
    mac: normalizeMac(x.mac),
    ip: x.ip ?? null,
    model: x.model ?? "",
    kind: kindFrom(x.type ?? x.model ?? ""),
    firmware: x.version ?? null,
    state: states[x.state ?? -1] ?? "unknown",
    clients: x.num_sta ?? null,
    uptimeSec: x.uptime ?? null,
  }));
  const clients: UnifiClient[] = rawClients.map((x) => ({
    mac: normalizeMac(x.mac),
    ip: x.ip ?? null,
    hostname: x.hostname ?? x.name ?? null,
    vendor: x.oui || null,
    wired: Boolean(x.is_wired),
    uplinkMac: normalizeMac(x.is_wired ? x.sw_mac : x.ap_mac),
    uplinkPort: x.is_wired && x.sw_port ? `Port ${x.sw_port}` : null,
    uplinkDeviceId: null,
  }));
  return { devices, clients };
}

export async function fetchUnifi(): Promise<{ devices: UnifiDevice[]; clients: UnifiClient[] }> {
  if (!config.unifi.configured) throw new Error("UniFi is not configured");
  return config.unifi.apiKey ? viaApiKey() : viaLogin();
}
