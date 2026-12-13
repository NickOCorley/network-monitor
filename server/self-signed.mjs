/**
 * Makes the portal's self-signed HTTPS certificate with Node's own crypto, for servers without the
 * openssl command (Windows). It's the same certificate `openssl req -x509` makes on Linux: a P-256
 * key, SHA-256, valid 825 days, O=Slice Network Monitor and CN=<first host name>, with the names as
 * subjectAltName, CA:FALSE, digitalSignature + keyEncipherment and serverAuth.
 *
 * Node can sign but not build an X.509 certificate, so the DER is put together here. Used by
 * server/https.mjs (first start, renewal) and src/lib/tls.ts (Settings → HTTPS → new self-signed).
 */
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import net from "node:net";

/* ----------------------------------------------------------------------- DER */

function len(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
};
const seq = (...parts) => tlv(0x30, ...parts);
const set = (...parts) => tlv(0x31, ...parts);
const octets = (b) => tlv(0x04, b);
const bits = (b, unused = 0) => tlv(0x03, Buffer.from([unused]), b);
const bool = (v) => tlv(0x01, Buffer.from([v ? 0xff : 0]));
const utf8 = (s) => tlv(0x0c, Buffer.from(s, "utf8"));
const explicit = (n, ...parts) => tlv(0xa0 + n, ...parts);

function integer(b) {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0 && b[i + 1] < 0x80) i++;
  b = b.subarray(i);
  return tlv(0x02, b[0] & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
}

function oid(dotted) {
  const [a, b, ...rest] = dotted.split(".").map(Number);
  const out = [40 * a + b];
  for (const n of rest) {
    const chunk = [n & 0x7f];
    for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift(0x80 | (v & 0x7f));
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

/** UTCTime (YYMMDDHHMMSSZ) until 2049, GeneralizedTime after, as RFC 5280 asks. */
function time(d) {
  const iso = d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z";
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(iso.slice(2), "ascii")) : tlv(0x18, Buffer.from(iso, "ascii"));
}

/** An IPv4 or IPv6 address as its 4 or 16 bytes. */
export function ipBytes(ip) {
  if (net.isIPv4(ip)) return Buffer.from(ip.split(".").map(Number));
  let text = ip.toLowerCase();
  let tail = [];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (v4) {
    tail = [...ipBytes(v4[1])];
    text = text.slice(0, -v4[1].length) + "0:0";
  }
  const [head, rest] = text.split("::");
  const left = head ? head.split(":") : [];
  const right = rest !== undefined && rest !== "" ? rest.split(":") : [];
  const groups = rest === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
  const out = Buffer.alloc(16);
  groups.forEach((g, i) => out.writeUInt16BE(parseInt(g || "0", 16), i * 2));
  if (tail.length) Buffer.from(tail).copy(out, 12);
  return out;
}

/* ---------------------------------------------------------------- certificate */

const OID = {
  ecdsaSha256: "1.2.840.10045.4.3.2",
  org: "2.5.4.10",
  cn: "2.5.4.3",
  san: "2.5.29.17",
  basicConstraints: "2.5.29.19",
  keyUsage: "2.5.29.15",
  extKeyUsage: "2.5.29.37",
  serverAuth: "1.3.6.1.5.5.7.3.1",
};

const extension = (id, critical, value) => seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));

/**
 * A new self-signed certificate for `names` (host names and IP addresses; the first host name is
 * the CN). Returns PEM text: { cert, key }, the key as unencrypted PKCS#8.
 */
export function makeSelfSignedPem(names, { days = 825, org = "Slice Network Monitor" } = {}) {
  if (!names.length) throw new Error("no names for the certificate");
  const cn = names.find((n) => net.isIP(n) === 0 && n !== "localhost" && !n.startsWith("*")) ?? names[0];
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, and always 16 bytes
  const name = seq(set(seq(oid(OID.org), utf8(org))), set(seq(oid(OID.cn), utf8(cn))));
  const now = Date.now();
  const sigAlg = seq(oid(OID.ecdsaSha256));
  const altNames = names.map((n) => (net.isIP(n) ? tlv(0x87, ipBytes(n)) : tlv(0x82, Buffer.from(n, "ascii"))));

  const tbs = seq(
    explicit(0, integer(Buffer.from([2]))), // v3
    integer(serial),
    sigAlg,
    name,
    seq(time(new Date(now - 60_000)), time(new Date(now + days * 86_400_000))),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    explicit(
      3,
      seq(
        extension(OID.san, false, seq(...altNames)),
        extension(OID.basicConstraints, true, seq()),
        // digitalSignature (bit 0) and keyEncipherment (bit 2): 1010 0000, 5 unused bits.
        extension(OID.keyUsage, true, bits(Buffer.from([0xa0]), 5)),
        extension(OID.extKeyUsage, false, seq(oid(OID.serverAuth))),
      ),
    ),
  );
  const signature = sign("sha256", tbs, privateKey); // DER-encoded ECDSA signature
  const der = seq(tbs, sigAlg, bits(signature));
  const pem = der.toString("base64").replace(/.{1,64}/g, "$&\n");
  return { cert: `-----BEGIN CERTIFICATE-----\n${pem}-----END CERTIFICATE-----\n`, key: privateKey.export({ type: "pkcs8", format: "pem" }) };
}
