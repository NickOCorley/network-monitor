import type { Metadata } from "next";
import { asc, isNull } from "drizzle-orm";
import { db } from "@/db";
import { devices } from "@/db/schema";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Page, PageHead, Panel, Stat } from "@/components/bits";
import { requireUser } from "@/lib/auth";
import { config } from "@/lib/config";
import { ipSortKey } from "@/lib/net";
import { displayName } from "@/poller/inventory";
import { s, space } from "@/ui/theme";
import { JobsTable } from "../settings/shared";
import { CertificateTable, loadCertificates } from "./certificate-table";
import { AddDomainControllers, ScanCertificates, ServiceForm } from "./service-forms";
import { loadServiceRows, ServiceTable } from "./service-table";

export const metadata: Metadata = { title: "Services" };

export default async function ServicesPage() {
  await requireUser();
  const rows = await loadServiceRows();
  const certs = await loadCertificates();
  const expiring = certs.filter(({ c }) => !c.selfSigned && c.validTo.getTime() - Date.now() <= 30 * 86_400_000);
  const all = await db().select({ id: devices.id, ip: devices.ip, name: devices.name, hostname: devices.hostname, sysName: devices.sysName }).from(devices).where(isNull(devices.mergedIntoId)).orderBy(asc(devices.ip));
  const deviceOptions = all
    .map((d) => ({ value: String(d.id), label: `${displayName(d)} (${d.ip})`, key: displayName(d).toLowerCase(), ip: ipSortKey(d.ip) }))
    .sort((a, b) => a.key.localeCompare(b.key) || a.ip - b.ip)
    .map(({ value, label }) => ({ value, label }));

  const active = rows.filter((r) => r.c.enabled);
  const down = active.filter((r) => r.c.status === "down");
  const flaky = active.filter((r) => r.c.status !== "down" && r.c.failures > 0);

  return (
    <Page>
      <AutoRefresh seconds={30} />
      <PageHead
        title="Services"
        intro="Checks that what runs on a device works, not just that the device answers ping: web pages, TCP ports, DNS servers and domain controllers. A check is down after two failures in a row."
        actions={config.ad.configured ? <AddDomainControllers /> : null}
      />

      {active.length || certs.length ? (
        <div style={s.grid(180, space.md)}>
          {active.length ? <Stat label="Checks" value={active.length} detail={rows.length > active.length ? `${rows.length - active.length} paused` : "all running"} icon="up" /> : null}
          {active.length ? <Stat label="Down" value={down.length} tone={down.length ? "bad" : "ok"} detail={down.length ? down.map((r) => r.c.name).slice(0, 3).join(", ") : "everything answers"} icon="down" /> : null}
          {flaky.length ? <Stat label="Failed once" value={flaky.length} tone="warn" detail="down if they fail again" /> : null}
          {certs.length ? <Stat label="Certificates expiring" value={expiring.length} tone={expiring.length ? "warn" : "ok"} detail={expiring.length ? "within 30 days" : `none of ${certs.length} within 30 days`} href="#certificates" /> : null}
        </div>
      ) : null}

      <Panel title="Checks" pad={false}>
        {rows.length ? (
          <ServiceTable rows={rows} showDevice devices={deviceOptions} />
        ) : (
          <Empty title="No service checks yet">Add one below, or from a device&apos;s page. {config.ad.configured ? "Check every domain controller adds one LDAP check per DC." : ""}</Empty>
        )}
      </Panel>

      <Panel title="Add a check">
        <ServiceForm devices={deviceOptions} />
      </Panel>

      <Panel id="certificates" title={`Certificates${certs.length ? ` (${certs.length})` : ""}`} actions={<ScanCertificates />} pad={false}>
        <p style={{ ...s.small, margin: 0, padding: "12px 18px" }}>
          Read once a day from {config.tlsScanPorts.length ? `ports ${config.tlsScanPorts.join(", ")} on every device that's up` : "nothing on devices (no ports set in Settings → Monitoring)"}, and from every HTTPS service check. Warnings go to the event log at 30, 14 and 7 days left. Self-signed certificates are listed without warnings: nothing trusts them, so their expiry changes nothing.
        </p>
        {certs.length ? <CertificateTable rows={certs} showDevice /> : <Empty title="No certificates found yet">The first scan runs shortly after start-up; Scan now runs it straight away.</Empty>}
      </Panel>

      <JobsTable names={["services", "certificates"]} title="Checking" fold={false} />
    </Page>
  );
}
