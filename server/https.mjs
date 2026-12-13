/**
 * Entry point of the production image: HTTPS in front of the Next.js server.
 *
 * One port serves both protocols. The first byte of each connection says which: a TLS handshake
 * goes to the HTTPS server, anything else gets a redirect to https:// on the same port. So
 * http://server:8080 and https://server:8080 both end up on HTTPS, with no second port to publish.
 *
 * Next.js itself (the standalone server.js) runs in this same process, on a free port on 127.0.0.1
 * that only this proxy talks to. The proxy tells it the request came over HTTPS (X-Forwarded-Proto),
 * which also makes sign-in cookies secure.
 *
 * The certificate is in NM_TLS_DIR (default: <NM_STATE_DIR>/app/tls, or ./tls):
 *   cert.pem    the certificate, then any intermediates
 *   key.pem     its private key (only the app's user can read it)
 *   meta.json   { source: "self-signed" | "installed", ... }, written last on every change
 * When there's none (or it can't be used), a self-signed one is made with openssl (on Windows, which
 * has no openssl command, with ./self-signed.mjs: the same certificate). The portal's
 * Settings → HTTPS page installs another; this file notices meta.json change and switches to it
 * without a restart. Self-signed certificates are renewed 30 days before they expire.
 *
 * NM_HTTPS=off turns all of this off and serves plain HTTP as before (behind a reverse proxy that
 * does HTTPS itself, for example).
 */
import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { makeSelfSignedPem } from "./self-signed.mjs";

const log = (...args) => console.log("[https]", ...args);
const PUBLIC_PORT = Number.parseInt(process.env.PORT ?? "", 10) || 8080;
const PUBLIC_HOST = process.env.HOSTNAME || "0.0.0.0";
const TLS_DIR = process.env.NM_TLS_DIR || (process.env.NM_STATE_DIR ? path.join(process.env.NM_STATE_DIR, "app", "tls") : path.resolve("tls"));
const CERT = path.join(TLS_DIR, "cert.pem");
const KEY = path.join(TLS_DIR, "key.pem");
const META = path.join(TLS_DIR, "meta.json");
const DAY = 86_400_000;
const RENEW_BEFORE = 30 * DAY;
// Only with a certificate someone installed: browsers ignore it on a certificate they don't trust,
// and once they've seen it they refuse a self-signed certificate on that name for this long.
const HSTS = "max-age=15552000";
const TLS_OPTIONS = { minVersion: "TLSv1.2" };

const startNext = () => createRequire(import.meta.url)("./server.js");

async function main() {
  const internalPort = await freePort();
  // For Next.js (read when server.js starts) and for the portal's Settings → HTTPS page.
  process.env.PORT = String(internalPort);
  process.env.HOSTNAME = "127.0.0.1";
  process.env.NM_TLS_DIR = TLS_DIR;
  process.env.NM_HTTPS_ACTIVE = "1";

  let current = ensureCertificate();
  const upstream = new http.Agent({ keepAlive: true });

  const proxy = (req, res, proto) => {
    const host = req.headers.host;
    const headers = { ...req.headers };
    for (const h of HOP_BY_HOP) delete headers[h];
    // This is the edge: whatever the client sent in these is replaced.
    delete headers["x-forwarded-port"];
    delete headers["x-real-ip"];
    headers["x-forwarded-proto"] = proto;
    headers["x-forwarded-for"] = req.socket.remoteAddress ?? "";
    if (host) headers["x-forwarded-host"] = host;
    else delete headers["x-forwarded-host"];

    const up = http.request({ host: "127.0.0.1", port: internalPort, method: req.method, path: req.url, headers, agent: upstream }, (ur) => {
      const out = { ...ur.headers };
      for (const h of HOP_BY_HOP) delete out[h];
      // A redirect Next.js built from its own plain-HTTP view of the request.
      if (proto === "https" && host && typeof out.location === "string" && out.location.startsWith(`http://${host}/`)) {
        out.location = `https://${out.location.slice("http://".length)}`;
      }
      if (proto === "https" && current.hsts) out["strict-transport-security"] = HSTS;
      res.writeHead(ur.statusCode ?? 502, ur.statusMessage, out);
      ur.pipe(res);
      ur.on("error", () => res.destroy());
    });
    up.on("error", () => {
      if (res.headersSent) return res.destroy();
      res.writeHead(502, { "content-type": "text/plain; charset=utf-8", "retry-after": "5", "cache-control": "no-store" });
      res.end("The portal is starting. Try again in a few seconds.\n");
    });
    res.on("close", () => {
      if (!res.writableFinished) up.destroy();
    });
    req.pipe(up);
  };

  const httpsServer = https.createServer({ ...TLS_OPTIONS, key: current.key, cert: current.cert }, (req, res) => proxy(req, res, "https"));
  httpsServer.on("tlsClientError", () => {}); // a browser rejecting a self-signed certificate, port scanners…

  // Plain HTTP: everything is sent to https:// on the same host and port. The one exception is the
  // container's own health check (from inside the container, so loopback), which updaters written
  // before HTTPS existed still make over plain HTTP.
  const httpServer = http.createServer((req, res) => {
    const url = req.url ?? "/";
    if (isLoopback(req.socket.remoteAddress) && url.split("?")[0] === "/api/oz/health") return proxy(req, res, "http");
    const host = req.headers.host;
    if (!host || !/^[A-Za-z0-9.:[\]-]{1,255}$/.test(host)) {
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8", connection: "close" });
      return res.end("This portal only answers over HTTPS. Use https:// in the address.\n");
    }
    res.writeHead(308, { location: `https://${host}${url.startsWith("/") ? url : "/"}`, "cache-control": "no-store", connection: "close" });
    res.end();
  });

  const front = net.createServer((socket) => {
    socket.on("error", () => socket.destroy());
    // A connection that never says anything isn't kept forever.
    socket.setTimeout(15_000, () => socket.destroy());
    socket.once("readable", function detect() {
      const first = socket.read(1);
      if (first === null) return void socket.once("readable", detect);
      socket.unshift(first);
      socket.setTimeout(0);
      // 0x16: a TLS handshake record.
      (first[0] === 0x16 ? httpsServer : httpServer).emit("connection", socket);
    });
  });

  // Switch to a new certificate when the portal writes one (meta.json is written last).
  const reload = (why) => {
    try {
      const next = readCertificate();
      httpsServer.setSecureContext({ ...TLS_OPTIONS, key: next.key, cert: next.cert });
      current = next;
      log(`now using ${describe(next)} (${why})`);
    } catch (err) {
      log(`couldn't switch certificates, keeping the current one: ${err.message}`);
    }
  };
  fs.watchFile(META, { interval: 2000 }, (now, prev) => {
    if (now.mtimeMs !== prev.mtimeMs) reload("changed in Settings");
  });
  // Renew the self-signed certificate before it runs out.
  setInterval(() => {
    if (current.meta.source === "installed" || !expiresSoon(current.leaf)) return;
    try {
      selfSign(defaultNames(current.meta.names));
      reload("the self-signed certificate was about to expire");
    } catch (err) {
      log(`couldn't renew the self-signed certificate: ${err.message}`);
    }
  }, 12 * 3600_000).unref();

  await new Promise((resolve, reject) => {
    front.once("error", reject);
    front.listen(PUBLIC_PORT, PUBLIC_HOST, resolve);
  });
  log(`listening on ${PUBLIC_HOST}:${PUBLIC_PORT} (HTTPS; plain HTTP is redirected), using ${describe(current)}`);
  startNext();
}

/* ------------------------------------------------------------------ certificate */

const HOP_BY_HOP = ["connection", "keep-alive", "proxy-connection", "transfer-encoding", "te", "trailer", "upgrade"];

const isLoopback = (a) => a === "127.0.0.1" || a === "::1" || (a ?? "").startsWith("::ffff:127.");

function readMeta() {
  try {
    const m = JSON.parse(fs.readFileSync(META, "utf8"));
    return m && typeof m === "object" ? m : {};
  } catch {
    return {};
  }
}

/** The saved certificate, checked: throws if it's missing, unreadable, or the key doesn't fit. */
function readCertificate() {
  const cert = fs.readFileSync(CERT, "utf8");
  const key = fs.readFileSync(KEY, "utf8");
  tls.createSecureContext({ ...TLS_OPTIONS, cert, key }); // throws when they don't belong together
  const meta = readMeta();
  return { cert, key, meta, leaf: new X509Certificate(cert), hsts: meta.source === "installed" };
}

const expiresSoon = (leaf) => new Date(leaf.validTo).getTime() - Date.now() < RENEW_BEFORE;

const describe = (c) => `${c.meta.source === "installed" ? "the installed" : "a self-signed"} certificate for ${c.leaf.subject.replace(/\n/g, ", ")}, valid until ${new Date(c.leaf.validTo).toISOString().slice(0, 10)}`;

/** The saved certificate if it can be used, otherwise a new self-signed one. */
function ensureCertificate() {
  let c = null;
  try {
    c = readCertificate();
  } catch (err) {
    if (err.code !== "ENOENT") {
      log(`the saved certificate can't be used (${err.message}); making a self-signed one instead`);
      for (const f of [CERT, KEY]) fs.rmSync(`${f}.unusable`, { force: true });
      for (const f of [CERT, KEY]) if (fs.existsSync(f)) fs.renameSync(f, `${f}.unusable`);
    }
  }
  if (c && c.meta.source !== "installed" && expiresSoon(c.leaf)) {
    log("the self-signed certificate expires soon; making a new one");
    c = null;
  }
  if (c && c.meta.source === "installed" && new Date(c.leaf.validTo).getTime() < Date.now()) {
    log("WARNING: the installed certificate has expired. Install a new one under Settings → HTTPS.");
  }
  if (!c) {
    selfSign(defaultNames(readMeta().names));
    c = readCertificate();
  }
  return c;
}

const DNS_NAME = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
const validName = (n) => net.isIP(n) !== 0 || (n.length <= 253 && DNS_NAME.test(n));

/**
 * Names for a self-signed certificate: those it had before, NM_TLS_NAMES (the installer passes the
 * server's host name and addresses), this machine's name and addresses, and localhost.
 */
function defaultNames(previous) {
  const names = [...(Array.isArray(previous) ? previous : []), ...(process.env.NM_TLS_NAMES ?? "").split(/[\s,]+/), os.hostname()];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (!a.internal && a.family === "IPv4") names.push(a.address);
  }
  names.push("localhost", "127.0.0.1");
  return [...new Set(names.map((n) => String(n).trim().toLowerCase()).filter((n) => n && validName(n)))].slice(0, 50);
}

/** Makes a self-signed certificate for `names` and saves it (cert.pem, key.pem, then meta.json). */
function selfSign(names) {
  fs.mkdirSync(TLS_DIR, { recursive: true, mode: 0o700 });
  const tmp = fs.mkdtempSync(path.join(TLS_DIR, ".new-"));
  try {
    const cn = names.find((n) => net.isIP(n) === 0 && n !== "localhost" && !n.startsWith("*")) ?? names[0] ?? "localhost";
    if (process.platform === "win32") {
      const pem = makeSelfSignedPem(names);
      fs.writeFileSync(path.join(tmp, "key.pem"), pem.key, { mode: 0o600 });
      fs.writeFileSync(path.join(tmp, "cert.pem"), pem.cert);
    } else {
      const san = names.map((n) => (net.isIP(n) ? `IP:${n}` : `DNS:${n}`)).join(",");
      execFileSync(
        "openssl",
        [
          "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-sha256", "-days", "825",
          "-subj", `/O=Slice Network Monitor/CN=${cn}`,
          "-addext", `subjectAltName=${san}`,
          "-addext", "basicConstraints=critical,CA:FALSE",
          "-addext", "keyUsage=critical,digitalSignature,keyEncipherment",
          "-addext", "extendedKeyUsage=serverAuth",
          "-keyout", path.join(tmp, "key.pem"), "-out", path.join(tmp, "cert.pem"),
        ],
        { stdio: ["ignore", "ignore", "pipe"], timeout: 30_000 },
      );
    }
    fs.chmodSync(path.join(tmp, "key.pem"), 0o600);
    fs.renameSync(path.join(tmp, "key.pem"), KEY);
    fs.renameSync(path.join(tmp, "cert.pem"), CERT);
    fs.writeFileSync(path.join(tmp, "meta.json"), JSON.stringify({ source: "self-signed", createdAt: new Date().toISOString(), names }, null, 2));
    fs.renameSync(path.join(tmp, "meta.json"), META);
    log(`made a self-signed certificate for ${names.join(", ")}`);
  } catch (err) {
    throw new Error(`couldn't make a self-signed certificate in ${TLS_DIR}: ${err.stderr?.toString().trim() || err.message}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/* ------------------------------------------------------------------------ start */

// Last, so every constant above exists before main() runs.
if (/^(off|false|0|no)$/i.test(process.env.NM_HTTPS ?? "")) {
  log(`NM_HTTPS is off: plain HTTP on port ${PUBLIC_PORT}`);
  startNext();
} else {
  await main();
}
