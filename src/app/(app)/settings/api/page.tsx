import type { Metadata } from "next";
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { apiTokens } from "@/db/schema";
import { Panel, TableWrap, mono, td, th } from "@/components/bits";
import { codeBlock } from "@/components/log-table";
import { timeAgo } from "@/lib/format";
import { serverAddress } from "@/lib/logs";
import { s, space } from "@/ui/theme";
import { CreateToken, RevokeToken } from "./token-forms";

export const metadata: Metadata = { title: "API and metrics · Settings" };

const ENDPOINTS: [string, string][] = [
  ["/api/metrics", "Prometheus metrics: devices up or down, response times, service checks, certificate expiry, port traffic, health readings, internet outages, jobs."],
  ["/api/v1/devices", "Every device with its status, addresses, type and tags. Filters: ?tag= ?kind= ?status= ?subnet=."],
  ["/api/v1/events", "The event log, newest first. Poll with ?after=<last id> for what's new, oldest first."],
  ["/api/v1/services", "Service checks with their status and uptime."],
  ["/api/v1/uptime", "The uptime report: ?period=30d|7d|90d|month|m:2026-11 ?target=99.9 and the Reports page filters."],
];

export default async function ApiSettingsPage() {
  const [tokens, host] = await Promise.all([db().select().from(apiTokens).orderBy(desc(apiTokens.createdAt)), serverAddress()]);
  const now = Date.now();
  const base = `https://${host}:8080`;
  return (
    <>
      <Panel title="API tokens">
        <div style={s.stack(space.md)}>
          <p style={{ ...s.small, margin: 0 }}>Tokens can read everything the portal shows, but can&apos;t change anything. Make one per thing that uses them, so you can revoke one without the others.</p>
          <CreateToken />
        </div>
      </Panel>
      {tokens.length ? (
        <Panel title={`Tokens (${tokens.length})`} pad={false}>
          <TableWrap>
            <thead>
              <tr>
                <th style={th}>Name</th>
                <th style={th}>Starts with</th>
                <th style={th}>Made</th>
                <th style={th}>Last used</th>
                <th style={th}>
                  <span style={s.srOnly}>Revoke</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((t) => (
                <tr key={t.id}>
                  <td style={{ ...td, fontWeight: 650 }}>{t.name}</td>
                  <td style={{ ...td, ...mono, fontSize: "0.84rem" }}>{t.prefix}…</td>
                  <td style={{ ...td, fontSize: "0.86rem" }}>
                    {timeAgo(t.createdAt, now)}
                    {t.createdBy ? <span style={s.small}> by {t.createdBy}</span> : null}
                  </td>
                  <td style={{ ...td, fontSize: "0.86rem" }}>{t.lastUsedAt ? `${timeAgo(t.lastUsedAt, now)}${t.lastUsedFrom ? ` from ${t.lastUsedFrom}` : ""}` : <span style={s.small}>Never</span>}</td>
                  <td style={{ ...td, textAlign: "right" }}>
                    <RevokeToken id={t.id} name={t.name} />
                  </td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </Panel>
      ) : null}
      <Panel title="Using the API">
        <div style={s.stack(space.md)}>
          <p style={{ ...s.small, margin: 0 }}>Send the token in the Authorization header. Signed in to the portal, you can also open these addresses in the browser.</p>
          <TableWrap>
            <tbody>
              {ENDPOINTS.map(([path, what]) => (
                <tr key={path}>
                  <td style={{ ...td, ...mono, fontSize: "0.84rem", whiteSpace: "nowrap" }}>{path}</td>
                  <td style={{ ...td, fontSize: "0.88rem" }}>{what}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
          <strong style={{ fontSize: "0.9rem" }}>Prometheus (prometheus.yml)</strong>
          <pre style={codeBlock}>{`scrape_configs:
  - job_name: network-monitor
    scheme: https
    metrics_path: /api/metrics
    scrape_interval: 60s
    authorization:
      credentials: <token>
    tls_config:
      insecure_skip_verify: true   # only while the portal has its self-signed certificate
    static_configs:
      - targets: ["${host}:8080"]`}</pre>
          <strong style={{ fontSize: "0.9rem" }}>From a script</strong>
          <pre style={codeBlock}>{`curl -k -H "Authorization: Bearer <token>" ${base}/api/v1/devices?status=down

# PowerShell
Invoke-RestMethod -SkipCertificateCheck -Headers @{ Authorization = "Bearer <token>" } ${base}/api/v1/events`}</pre>
        </div>
      </Panel>
    </>
  );
}
