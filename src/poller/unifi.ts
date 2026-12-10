/**
 * UniFi Network controller client. Two ways in:
 *  - UNIFI_USERNAME + UNIFI_PASSWORD: the classic API. Works on a self-hosted Network Application
 *    (the Windows/Linux controller, https://host:8443, /api/login) and on UniFi OS consoles
 *    (/api/auth/login, then /proxy/network/...). Gives which switch port / AP each client is on.
 *  - UNIFI_API_KEY (UniFi OS consoles, Network 9+ only): the official integration API.
 * UNIFI_CONTROLLER says which kind it is; "auto" asks the server.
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

/** The controller's own error code, like "api.err.Invalid", when it sent one. */
function apiError(res: Res): string | null {
  try {
    return (JSON.parse(res.body) as { meta?: { msg?: string } }).meta?.msg ?? null;
  } catch {
    return null;
  }
}

const loginMessages: Record<string, string> = {
  "api.err.Invalid": "wrong username or password",
  "api.err.Ubic2faTokenRequired": "this account uses two-factor sign-in. Create a local admin without it",
  "api.err.LoginRequired": "the controller refused the login",
};

/**
 * Self-hosted Network Application or UniFi OS? A self-hosted controller redirects / to /manage;
 * a UniFi OS console serves its app at / and sends an X-CSRF-Token header.
 */
async function isUnifiOs(url: string): Promise<boolean> {
  const mode = config.unifi.controller;
  if (mode !== "auto") return mode === "unifi-os";
  const port = new URL(url).port;
  try {
    const res = await request(`${url}/`);
    if (res.headers["x-csrf-token"]) return true;
    if (res.status >= 300 && res.status < 400) return !String(res.headers.location ?? "").includes("/manage");
  } catch {
    // Fall through to the port guess; the login below reports the real connection error.
  }
  return port !== "8443";
}

async function viaLogin(): Promise<{ devices: UnifiDevice[]; clients: UnifiClient[] }> {
  const { url, username, password, site } = config.unifi;
  const creds = { username, password, remember: false };

  let prefix = (await isUnifiOs(url)) ? "/proxy/network" : "";
  let res = await request(`${url}${prefix ? "/api/auth/login" : "/api/login"}`, { method: "POST", body: creds });
  // Guessed wrong in auto mode: try the other kind once.
  if (config.unifi.controller === "auto" && (res.status === 404 || res.status === 405)) {
    prefix = prefix ? "" : "/proxy/network";
    res = await request(`${url}${prefix ? "/api/auth/login" : "/api/login"}`, { method: "POST", body: creds });
  }
  if (res.status < 200 || res.status >= 300) {
    const code = apiError(res);
    const why = (code && loginMessages[code]) ?? (res.status === 401 || res.status === 403 ? "wrong username or password" : res.status === 404 ? `no UniFi login page at this address. Check the address and the controller type` : code);
    throw new Error(`UniFi login failed (HTTP ${res.status})${why ? `: ${why}` : ""}`);
  }

  const cookie = (res.headers["set-cookie"] ?? []).map((c) => c.split(";")[0]).join("; ");
  // UniFi OS sends the CSRF token as a header; the self-hosted controller as a csrf_token cookie.
  const csrf = res.headers["x-csrf-token"] ?? /(?:^|; )csrf_token=([^;]+)/.exec(cookie)?.[1];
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
  // Best effort: end the session so logins don't pile up on the controller.
  request(`${url}${prefix === "" ? "/api/logout" : "/api/auth/logout"}`, { method: "POST", headers, body: {} }).catch(() => {});

  if (apiError(d) === "api.err.NoSiteContext" || apiError(c) === "api.err.NoSiteContext")
    throw new Error(`UniFi site "${site}" wasn't found. Use the site ID from the controller's address bar (…/manage/site/<id>/…).`);
  const rawDevices = json<Wrapped<D>>(d, "UniFi devices").data;
  const rawClients = json<Wrapped<C>>(c, "UniFi clients").data;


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
