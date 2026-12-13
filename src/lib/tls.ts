import "server-only";

/**
 * The portal's HTTPS certificate. Serving it is server/https.mjs's job (it runs in front of Next.js
 * in the same process); this file reads, checks and replaces the files that one serves:
 *
 *   <NM_TLS_DIR>/cert.pem    the certificate, then any intermediates
 *   <NM_TLS_DIR>/key.pem     its private key, unencrypted, readable only by the app's user
 *   <NM_TLS_DIR>/meta.json   { source: "self-signed" | "installed", ... }, written last
 *
 * server/https.mjs watches meta.json and switches to the new certificate within a few seconds,
 * without a restart. It sets NM_HTTPS_ACTIVE and NM_TLS_DIR; in development (npm run dev) neither
 * is set and there's no certificate to manage.
 */
import { spawn } from "node:child_process";
import { X509Certificate, createPrivateKey, randomBytes, type KeyObject } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { isIP } from "node:net";
import os from "node:os";
import path from "node:path";
import tls from "node:tls";
import { makeSelfSignedPem } from "../../server/self-signed.mjs";
import { renameRetry } from "./fs-retry";

export const httpsActive = () => process.env.NM_HTTPS_ACTIVE === "1" && Boolean(process.env.NM_TLS_DIR);
const dir = () => process.env.NM_TLS_DIR || "";
const file = (name: string) => path.join(dir(), name);

export type TlsMeta = { source?: "self-signed" | "installed"; createdAt?: string; installedAt?: string; installedBy?: string; names?: string[] };

export type CertificateInfo = {
  source: "self-signed" | "installed";
  /** Common name, or the whole subject when it has none. */
  subject: string;
  issuer: string;
  names: string[];
  validFrom: Date;
  validTo: Date;
  fingerprint: string;
  /** Certificates in the file, the server's own included. */
  chainLength: number;
  keyType: string;
  meta: TlsMeta;
};

/* --------------------------------------------------------------------- reading */

const PEM_BLOCK = /-----BEGIN ([A-Z0-9 ]+)-----[\s\S]+?-----END \1-----/g;

function pemBlocks(text: string): { type: string; pem: string }[] {
  return [...text.matchAll(PEM_BLOCK)].map((m) => ({ type: m[1]!, pem: m[0] }));
}

/** "CN=x\nO=y" → the CN, or the whole thing on one line. */
function commonName(dn: string) {
  const cn = dn.split("\n").find((l) => l.startsWith("CN="));
  return cn ? cn.slice(3) : dn.replace(/\n/g, ", ");
}

/** "DNS:a, IP Address:1.2.3.4" → ["a", "1.2.3.4"] */
const altNames = (x: X509Certificate) =>
  (x.subjectAltName ?? "")
    .split(", ")
    .map((s) => s.replace(/^(DNS|IP Address):/, "").trim())
    .filter(Boolean);

function keyType(x: X509Certificate) {
  const k = x.publicKey;
  const d = k.asymmetricKeyDetails;
  if (k.asymmetricKeyType === "rsa") return `RSA ${d?.modulusLength ?? ""}`.trim();
  if (k.asymmetricKeyType === "ec") return `ECDSA ${d?.namedCurve === "prime256v1" ? "P-256" : d?.namedCurve === "secp384r1" ? "P-384" : (d?.namedCurve ?? "")}`.trim();
  return (k.asymmetricKeyType ?? "unknown").toUpperCase();
}

async function readMeta(): Promise<TlsMeta> {
  try {
    return JSON.parse(await readFile(file("meta.json"), "utf8")) as TlsMeta;
  } catch {
    return {};
  }
}

/** The certificate being served, or null when HTTPS is off or there's none yet. */
export async function readCertificate(): Promise<CertificateInfo | null> {
  if (!httpsActive()) return null;
  let text: string;
  try {
    text = await readFile(file("cert.pem"), "utf8");
  } catch {
    return null;
  }
  const certs = pemBlocks(text).filter((b) => b.type === "CERTIFICATE");
  if (!certs.length) return null;
  const leaf = new X509Certificate(certs[0]!.pem);
  const meta = await readMeta();
  return {
    source: meta.source === "installed" ? "installed" : "self-signed",
    subject: commonName(leaf.subject),
    issuer: commonName(leaf.issuer),
    names: altNames(leaf),
    validFrom: new Date(leaf.validFrom),
    validTo: new Date(leaf.validTo),
    fingerprint: leaf.fingerprint256,
    chainLength: certs.length,
    keyType: keyType(leaf),
    meta,
  };
}

/** The served file as it is (certificate and intermediates), for downloading. */
export async function certificatePem(): Promise<string | null> {
  if (!httpsActive()) return null;
  return readFile(file("cert.pem"), "utf8").catch(() => null);
}

/* --------------------------------------------------------------------- writing */

async function writeAtomic(name: string, data: string, mode: number) {
  const tmp = file(`.${name}.${randomBytes(6).toString("hex")}.tmp`);
  await writeFile(tmp, data, { mode });
  await renameRetry(tmp, file(name));
}

/** Replaces the served certificate. meta.json goes last: it's what server/https.mjs watches. */
async function save(certPem: string, keyPem: string, meta: TlsMeta) {
  await mkdir(dir(), { recursive: true, mode: 0o700 });
  await writeAtomic("key.pem", keyPem, 0o600);
  await writeAtomic("cert.pem", certPem, 0o644);
  await writeAtomic("meta.json", JSON.stringify(meta, null, 2) + "\n", 0o644);
}

function run(cmd: string, args: string[], opts: { input?: Buffer; env?: Record<string, string> } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...opts.env }, stdio: ["pipe", "pipe", "pipe"], timeout: 30_000 });
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    p.stdin.on("error", () => {});
    p.stdin.end(opts.input);
  });
}

/* ------------------------------------------------------------------ self-signed */

const DNS_NAME = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i;
export const validName = (n: string) => isIP(n) !== 0 || (n.length <= 253 && DNS_NAME.test(n));

/** Host names and addresses from free text (commas, spaces or new lines between them). */
export function parseNames(text: string): { names: string[]; bad: string[] } {
  const all = [...new Set(text.split(/[\s,;]+/).map((n) => n.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1")).filter(Boolean))];
  return { names: all.filter(validName), bad: all.filter((n) => !validName(n)) };
}

/** What a new self-signed certificate should cover: the address in use now, then what it had. */
export function suggestedNames(host: string | null, current: string[] = []) {
  const h = (host ?? "").replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1").toLowerCase();
  const names = [h, ...current, ...(process.env.NM_TLS_NAMES ?? "").split(/[\s,]+/), os.hostname().toLowerCase(), "localhost", "127.0.0.1"];
  return [...new Set(names.filter((n) => n && validName(n)))];
}

/** Makes a new self-signed certificate for `names` and starts using it. */
export async function makeSelfSigned(names: string[]) {
  if (!httpsActive()) throw new Error("HTTPS isn't handled by the portal here.");
  if (!names.length) throw new Error("Enter at least one name or address.");
  await mkdir(dir(), { recursive: true, mode: 0o700 });
  const tmp = file(`.new-${randomBytes(6).toString("hex")}`);
  await mkdir(tmp, { mode: 0o700 });
  try {
    const cn = names.find((n) => isIP(n) === 0 && n !== "localhost" && !n.startsWith("*")) ?? names[0]!;
    // Same certificate as server/https.mjs makes on first start. Windows has no openssl command:
    // there it's made with Node's crypto (server/self-signed.mjs), with the same contents.
    if (process.platform === "win32") {
      const pem = makeSelfSignedPem(names);
      await save(pem.cert, pem.key, { source: "self-signed", createdAt: new Date().toISOString(), names });
      return;
    }
    const san = names.map((n) => (isIP(n) ? `IP:${n}` : `DNS:${n}`)).join(",");
    const r = await run("openssl", [
      "req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-sha256", "-days", "825",
      "-subj", `/O=Slice Network Monitor/CN=${cn}`,
      "-addext", `subjectAltName=${san}`,
      "-addext", "basicConstraints=critical,CA:FALSE",
      "-addext", "keyUsage=critical,digitalSignature,keyEncipherment",
      "-addext", "extendedKeyUsage=serverAuth",
      "-keyout", path.join(tmp, "key.pem"), "-out", path.join(tmp, "cert.pem"),
    ]);
    if (r.code !== 0) throw new Error(`openssl couldn't make the certificate: ${r.stderr.trim().split("\n").pop()}`);
    const [cert, key] = await Promise.all([readFile(path.join(tmp, "cert.pem"), "utf8"), readFile(path.join(tmp, "key.pem"), "utf8")]);
    await save(cert, key, { source: "self-signed", createdAt: new Date().toISOString(), names });
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

/* -------------------------------------------------------------------- installing */

export type InstallInput = {
  /** PEM (certificate, optionally intermediates and the key), DER, or PFX/PKCS#12. */
  cert: Buffer;
  /** PEM private key. Not needed when it's in the certificate file. */
  key?: Buffer;
  /** PEM or DER intermediates. */
  chain?: Buffer;
  /** For an encrypted key or a PFX file. */
  password: string;
  by: string;
};

export type InstallResult = { ok: string } | { error: string; field?: "cert" | "key" | "chain" | "password" };

const looksLikePem = (b: Buffer) => b.toString("latin1").includes("-----BEGIN ");

/** Thrown by readPfx when this server has no openssl command (Windows, unless it's been installed). */
const NO_OPENSSL = "no-openssl";

/** Certificates and keys from a PFX/PKCS#12 file, via openssl (the password goes in the environment, not the command line). */
async function readPfx(data: Buffer, password: string): Promise<{ certs: string[]; keys: string[] } | null> {
  for (const legacy of [false, true]) {
    const r = await run("openssl", ["pkcs12", "-nodes", "-passin", "env:NM_PFX_PASS", ...(legacy ? ["-legacy"] : [])], { input: data, env: { NM_PFX_PASS: password } }).catch((e: NodeJS.ErrnoException) => {
      throw e.code === "ENOENT" ? new Error(NO_OPENSSL) : e;
    });
    if (r.code !== 0) continue;
    const blocks = pemBlocks(r.stdout);
    return { certs: blocks.filter((b) => b.type === "CERTIFICATE").map((b) => b.pem), keys: blocks.filter((b) => b.type.endsWith("PRIVATE KEY")).map((b) => b.pem) };
  }
  return null;
}

/** Certificates (as PEM) from a PEM or DER file. */
function readCerts(data: Buffer): string[] {
  if (looksLikePem(data)) return pemBlocks(data.toString("utf8")).filter((b) => b.type === "CERTIFICATE").map((b) => b.pem);
  try {
    return [new X509Certificate(data).toString()];
  } catch {
    return [];
  }
}

/**
 * Checks a certificate and its key and, if they're good, starts serving them: the key must belong
 * to the certificate, and the certificate must be valid now. Intermediates are put after it.
 */
export async function installCertificate(input: InstallInput): Promise<InstallResult> {
  if (!httpsActive()) return { error: "HTTPS isn't handled by the portal here." };

  // Certificates and keys from whatever was given.
  let certs: string[] = [];
  const keys: string[] = [];
  if (looksLikePem(input.cert)) {
    const blocks = pemBlocks(input.cert.toString("utf8"));
    certs = blocks.filter((b) => b.type === "CERTIFICATE").map((b) => b.pem);
    keys.push(...blocks.filter((b) => b.type.endsWith("PRIVATE KEY")).map((b) => b.pem));
    if (!certs.length) return { error: "There's no certificate in that file (no BEGIN CERTIFICATE block).", field: "cert" };
  } else {
    certs = readCerts(input.cert);
    if (!certs.length) {
      let noOpenssl = false;
      const pfx = await readPfx(input.cert, input.password).catch((e: Error) => {
        noOpenssl = e.message === NO_OPENSSL;
        return null;
      });
      if (noOpenssl) {
        return {
          error:
            "PFX files are read with OpenSSL, which this server doesn't have. Upload the certificate and its key as PEM files instead, or install OpenSSL on the server (winget install ShiningLight.OpenSSL.Light) and restart the portal.",
          field: "cert",
        };
      }
      if (!pfx) {
        return {
          error: input.password
            ? "That file couldn't be read: it isn't a PEM or DER certificate, and as a PFX file the password is wrong (or it uses an old format: export it again with AES encryption)."
            : "That file couldn't be read. If it's a PFX/P12 file, enter its password.",
          field: input.password ? "password" : "cert",
        };
      }
      certs = pfx.certs;
      keys.push(...pfx.keys);
      if (!certs.length) return { error: "That PFX file has no certificate in it.", field: "cert" };
    }
  }
  if (input.key?.length) {
    const blocks = pemBlocks(input.key.toString("utf8")).filter((b) => b.type.endsWith("PRIVATE KEY"));
    if (!blocks.length) return { error: "There's no private key in that file (no BEGIN … PRIVATE KEY block).", field: "key" };
    keys.unshift(...blocks.map((b) => b.pem));
  }
  if (input.chain?.length) {
    const chain = readCerts(input.chain);
    if (!chain.length) return { error: "There are no certificates in the intermediates file.", field: "chain" };
    certs.push(...chain);
  }
  if (!keys.length) return { error: "Choose the private key file that goes with the certificate.", field: "key" };

  let key: KeyObject;
  try {
    key = createPrivateKey({ key: keys[0]!, format: "pem", passphrase: input.password || undefined });
  } catch (err) {
    const encrypted = /ENCRYPTED/.test(keys[0]!) || /passphrase|bad decrypt/i.test((err as Error).message);
    if (encrypted) return { error: input.password ? "That isn't the private key's password." : "The private key is password-protected. Enter its password.", field: "password" };
    return { error: `The private key couldn't be read: ${(err as Error).message}`, field: "key" };
  }

  // The server's own certificate is the one the key belongs to; the rest are intermediates.
  const x509 = certs.map((pem) => new X509Certificate(pem));
  const leafIndex = x509.findIndex((x) => x.checkPrivateKey(key));
  if (leafIndex < 0) return { error: "The private key doesn't belong to this certificate. Check that you picked the key that was made with its request.", field: "key" };
  const leaf = x509[leafIndex]!;
  const seen = new Set([leaf.fingerprint256]);
  const others = x509.filter((x) => !seen.has(x.fingerprint256) && seen.add(x.fingerprint256));

  const now = Date.now();
  const from = new Date(leaf.validFrom);
  const to = new Date(leaf.validTo);
  if (to.getTime() < now) return { error: `This certificate expired on ${to.toDateString()}.`, field: "cert" };
  if (from.getTime() > now + 5 * 60_000) return { error: `This certificate isn't valid until ${from.toUTCString()}. Check the server's clock, or install it then.`, field: "cert" };
  if (leaf.ca) return { error: "That's a CA certificate, not one for a server. Choose the certificate issued to this server.", field: "cert" };

  const certPem = [leaf, ...others].map((x) => x.toString().trim()).join("\n") + "\n";
  const keyPem = key.export({ type: "pkcs8", format: "pem" }).toString();
  try {
    tls.createSecureContext({ cert: certPem, key: keyPem });
  } catch (err) {
    return { error: `The certificate and key can't be used together: ${(err as Error).message}` };
  }

  await save(certPem, keyPem, { source: "installed", installedAt: new Date().toISOString(), installedBy: input.by });

  const selfIssued = leaf.checkIssued(leaf);
  const issuerIncluded = others.some((x) => leaf.checkIssued(x));
  const names = altNames(leaf);
  const notes = [
    `Installed the certificate for ${names.length ? names.slice(0, 4).join(", ") + (names.length > 4 ? ` and ${names.length - 4} more` : "") : commonName(leaf.subject)}, valid until ${to.toDateString()}.`,
    "New connections use it within a few seconds: reload the page to see it.",
    !selfIssued && !issuerIncluded ? "No intermediate certificate was included. If browsers say the certificate isn't trusted, install it again with the intermediates from your certificate authority." : null,
  ];
  return { ok: notes.filter(Boolean).join(" ") };
}
