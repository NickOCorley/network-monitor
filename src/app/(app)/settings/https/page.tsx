import type { Metadata } from "next";
import { headers } from "next/headers";
import { Facts, Panel } from "@/components/bits";
import { httpsActive, readCertificate, suggestedNames } from "@/lib/tls";
import { Badge } from "@/ui/components";
import { Notice } from "@/ui/notice";
import { color, font, radius, s, space } from "@/ui/theme";
import { InstallCertificateForm, SelfSignedForm } from "./https-forms";

export const metadata: Metadata = { title: "HTTPS · Settings" };

const date = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export default async function HttpsPage() {
  if (!httpsActive()) {
    return (
      <Panel title="HTTPS certificate">
        <Notice tone="info" title="HTTPS isn't handled by the portal here">
          In development (npm run dev), and when NM_HTTPS is off, the portal serves plain HTTP and leaves HTTPS to a reverse proxy in front of it. The Docker image serves HTTPS itself.
        </Notice>
      </Panel>
    );
  }
  const cert = await readCertificate();
  const host = (await headers()).get("host");
  const code = { fontFamily: font.mono, fontSize: "0.82rem", overflowWrap: "anywhere" } as const;

  if (!cert) {
    return (
      <Panel title="HTTPS certificate">
        <Notice tone="bad" title="No certificate">
          The certificate file can&apos;t be read. Restart the portal to make a new self-signed one, or install one below.
        </Notice>
        <div style={{ marginTop: space.lg }}>
          <InstallCertificateForm />
        </div>
      </Panel>
    );
  }

  const days = Math.floor((cert.validTo.getTime() - Date.now()) / 86_400_000);
  const selfSigned = cert.source === "self-signed";
  const expiry =
    days < 0 ? <Badge tone="bad">Expired</Badge> : days <= 30 ? <Badge tone="warn">{`${days} day${days === 1 ? "" : "s"} left`}</Badge> : <Badge tone="ok">Valid</Badge>;

  return (
    <>
      <Panel
        title="Current certificate"
        actions={
          <a
            href="/api/tls/certificate"
            download
            style={{ ...s.row(6), fontSize: "0.88rem", fontWeight: 650, color: color.accentStrong, textDecoration: "none", padding: "6px 12px", border: `1px solid ${color.border}`, borderRadius: radius.md }}
          >
            Download
          </a>
        }
      >
        <div style={s.stack(space.md)}>
          {selfSigned ? (
            <Notice tone="info" title="Self-signed: browsers will warn">
              Every page is sent over HTTPS, so traffic is encrypted, but browsers say the connection isn&apos;t private because no authority they trust vouches for this
              certificate. To stop the warning, install a certificate from your own certificate authority (Active Directory Certificate Services, for example) or a public one
              below. Or download this one and add it to Trusted Root Certification Authorities on the computers that use the portal.
            </Notice>
          ) : days < 0 ? (
            <Notice tone="bad" title="This certificate has expired">
              Browsers refuse it. Install a renewed certificate below.
            </Notice>
          ) : days <= 30 ? (
            <Notice tone="warn" title="Renew this certificate soon">
              It expires on {date(cert.validTo)}. Install the renewed one below before then.
            </Notice>
          ) : null}
          <Facts
            items={[
              ["Type", <span key="t" style={s.row(space.sm)}>
                {selfSigned ? "Self-signed (made by the portal)" : "Installed"}
                {selfSigned ? <Badge>Self-signed</Badge> : <Badge tone="ok">Installed</Badge>}
              </span>],
              ["Issued to", cert.subject],
              ["Names", cert.names.length ? cert.names.join(", ") : null],
              ["Issued by", selfSigned ? null : cert.issuer],
              ["Valid", <span key="v" style={s.row(space.sm)}>
                {date(cert.validFrom)} to {date(cert.validTo)}
                {expiry}
              </span>],
              ["Key", cert.keyType],
              ["Chain", selfSigned ? null : cert.chainLength > 1 ? `${cert.chainLength - 1} intermediate${cert.chainLength === 2 ? "" : "s"} included` : "No intermediates"],
              ["Installed", cert.meta.installedAt ? `${date(new Date(cert.meta.installedAt))}${cert.meta.installedBy ? ` by ${cert.meta.installedBy}` : ""}` : null],
              ["SHA-256 fingerprint", <span key="f" style={code}>{cert.fingerprint}</span>],
            ]}
          />
          <p style={s.small}>
            Every connection uses HTTPS: an address starting with http:// is sent to https:// on the same port.
            {selfSigned ? null : " Browsers are also told to use HTTPS only (HSTS)."}
          </p>
        </div>
      </Panel>

      <Panel title="Install a certificate">
        <div style={s.stack(space.md)}>
          <p style={s.small}>
            A certificate for this server&apos;s name from your certificate authority, with its private key. It&apos;s checked (the key must belong to it, and it must be valid now) before
            it replaces the current one. The portal switches to it within a few seconds, without a restart.
          </p>
          <InstallCertificateForm />
        </div>
      </Panel>

      <Panel title="Self-signed certificate">
        <div style={s.stack(space.md)}>
          <p style={s.small}>
            {selfSigned
              ? "Make a new one when the portal is reached by a name or address the current one doesn't list. It's valid for 825 days and renewed automatically before it runs out."
              : "Stop using the installed certificate and go back to one the portal makes itself."}
          </p>
          <SelfSignedForm names={suggestedNames(host, selfSigned ? cert.names : (cert.meta.names ?? []))} replacingInstalled={!selfSigned} />
        </div>
      </Panel>
    </>
  );
}
