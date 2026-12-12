import type { Metadata } from "next";
import Link from "next/link";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { DEVICE_KINDS, devices, subnets, type Device } from "@/db/schema";
import { TagList } from "@/components/tag-list";
import { allTags, deviceWhere, FILTER_KEYS, isFiltered, type DeviceSearch } from "@/lib/device-filters";
import { AutoRefresh } from "@/components/auto-refresh";
import { Empty, Page, PageHead, Panel, Sources, StatusPill, TableWrap, mono, td, th } from "@/components/bits";
import { requireUser } from "@/lib/auth";
import { config } from "@/lib/config";
import { kindLabels, ms, timeAgo } from "@/lib/format";
import { ipSortKey } from "@/lib/net";
import { displayName } from "@/poller/inventory";
import { Button, RowLink, HoverRow } from "@/components/interactive";
import { KindLabel } from "@/components/device-icon";
import { Input } from "@/ui/form";
import { Select } from "@/ui/select";
import { color, s, space } from "@/ui/theme";
import { AddDeviceForm, RemoveStale } from "./device-forms";
import { BulkTag } from "./tag-forms";

export const metadata: Metadata = { title: "Devices" };

type Search = DeviceSearch & { sort?: string; dir?: string };

const SORTS = ["status", "name", "ip", "type", "uplink", "source", "response"] as const;
type SortKey = (typeof SORTS)[number];
type Row = { d: Device; uplinkName: string | null; uplinkHost: string | null; uplinkSys: string | null; uplinkIp: string | null };

const STATUS_RANK = (d: Device) => (!d.monitored ? 3 : d.status === "down" ? 0 : d.status === "unknown" ? 1 : 2);
const uplinkLabel = (r: Row) => (r.d.uplinkDeviceId && r.uplinkIp ? r.uplinkName || r.uplinkHost?.split(".")[0] || r.uplinkSys || r.uplinkIp : null);
const text = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** Sort value per column; null always sorts last, whichever the direction. */
function compareRows(key: SortKey, a: Row, b: Row): number | null {
  switch (key) {
    case "status":
      return STATUS_RANK(a.d) - STATUS_RANK(b.d);
    case "name":
      return text(displayName(a.d), displayName(b.d));
    case "ip":
      return ipSortKey(a.d.ip) - ipSortKey(b.d.ip);
    case "type":
      return text(kindLabels[a.d.kind] ?? a.d.kind, kindLabels[b.d.kind] ?? b.d.kind);
    case "uplink": {
      const x = uplinkLabel(a);
      const y = uplinkLabel(b);
      if (x === null || y === null) return x === y ? 0 : null;
      return text(`${x} ${a.d.uplinkPort ?? ""}`, `${y} ${b.d.uplinkPort ?? ""}`);
    }
    case "source":
      return text(a.d.sources.join(","), b.d.sources.join(","));
    case "response": {
      const x = a.d.status === "up" && a.d.monitored ? a.d.latencyMs : null;
      const y = b.d.status === "up" && b.d.monitored ? b.d.latencyMs : null;
      if (x === null || y === null) return x === y ? 0 : null;
      return x - y;
    }
  }
}

function sortRows(rows: Row[], key: SortKey, desc: boolean) {
  const missing = (r: Row) => (key === "uplink" ? uplinkLabel(r) === null : key === "response" ? !(r.d.status === "up" && r.d.monitored && r.d.latencyMs !== null) : false);
  rows.sort((a, b) => {
    const ma = missing(a);
    const mb = missing(b);
    if (ma !== mb) return ma ? 1 : -1;
    const c = ma ? 0 : (compareRows(key, a, b) ?? 0);
    // Ties fall back to the address, always ascending.
    return c !== 0 ? (desc ? -c : c) : ipSortKey(a.d.ip) - ipSortKey(b.d.ip);
  });
}

export default async function DevicesPage({ searchParams }: { searchParams: Promise<Search> }) {
  await requireUser();
  const sp = await searchParams;
  const now = Date.now();
  const q = sp.q?.trim() ?? "";
  const where = deviceWhere(sp);
  const tags = await allTags();

  const uplink = alias(devices, "uplink");
  const rows = await db()
    .select({ d: devices, uplinkName: uplink.name, uplinkHost: uplink.hostname, uplinkSys: uplink.sysName, uplinkIp: uplink.ip })
    .from(devices)
    .leftJoin(uplink, eq(devices.uplinkDeviceId, uplink.id))
    .where(where.length ? and(...where) : undefined)
    .limit(2000);
  const sortKey: SortKey = SORTS.includes(sp.sort as SortKey) ? (sp.sort as SortKey) : "ip";
  const desc = sp.dir === "desc";
  sortRows(rows, sortKey, desc);
  /** Link for a column header: same filters, this column, flipped direction when it's already the sort. */
  const sortHref = (key: SortKey) => {
    const p = new URLSearchParams();
    for (const k of FILTER_KEYS) if (sp[k]) p.set(k, sp[k]!);
    const nextDesc = key === sortKey ? !desc : false;
    if (key !== "ip" || nextDesc) p.set("sort", key);
    if (nextDesc) p.set("dir", "desc");
    const qs = p.toString();
    return qs ? `/devices?${qs}` : "/devices";
  };
  const head = (key: SortKey, label: string, align?: "right") => <SortHeader key={key} label={label} href={sortHref(key)} active={sortKey === key} desc={desc} align={align} />;
  const others = new Map<number, string[]>();
  for (const m of await db().select({ ip: devices.ip, of: devices.mergedIntoId }).from(devices).where(isNotNull(devices.mergedIntoId))) {
    others.set(m.of!, [...(others.get(m.of!) ?? []), m.ip].sort((a, b) => ipSortKey(a) - ipSortKey(b)));
  }

  const subnetList = await db().select({ id: subnets.id, cidr: subnets.cidr, name: subnets.name }).from(subnets);
  subnetList.sort((a, b) => ipSortKey(a.cidr.split("/")[0]!) - ipSortKey(b.cidr.split("/")[0]!));
  const [{ stale } = { stale: 0 }] = await db()
    .select({ stale: sql<number>`count(*)::int` })
    .from(devices)
    .where(and(isNull(devices.mergedIntoId), sql`coalesce(${devices.lastSeenAt}, ${devices.firstSeenAt}) < now() - interval '14 days'`));

  const filtered = isFiltered(sp);
  const search: DeviceSearch = Object.fromEntries(FILTER_KEYS.filter((k) => sp[k]).map((k) => [k, sp[k]]));
  const skipKinds = config.skipKinds;
  const viewingHidden = sp.status?.startsWith("hidden") ?? false;
  // Hidden devices that would match the other filters, so a search doesn't seem to miss them.
  const hiddenMatches = viewingHidden ? 0 : ((await db().select({ n: sql<number>`count(*)::int` }).from(devices).where(and(...deviceWhere({ ...sp, status: "hidden" }))))[0]?.n ?? 0);
  const hiddenHref = `/devices?${new URLSearchParams({ ...search, status: "hidden" } as Record<string, string>).toString()}`;

  return (
    <Page>
      <AutoRefresh seconds={60} />
      <PageHead
        title="Devices"
        intro={
          <>
            {rows.length} {filtered ? "matching" : "known"} device{rows.length === 1 ? "" : "s"}. Click one for details, charts and settings.
            {hiddenMatches ? (
              <>
                {" "}
                <Link href={hiddenHref} style={{ color: color.link, fontWeight: 600 }}>
                  {hiddenMatches} hidden
                </Link>{" "}
                ({skipKinds.length ? "types that aren't monitored, or hidden by MAC" : "hidden by MAC"}).
              </>
            ) : null}
            {viewingHidden ? " Hidden devices aren't monitored. Open one to unhide it or monitor it anyway." : null}
          </>
        }
      />

      {/* One text field, so Enter submits; the dropdowns submit as soon as they change. */}
      <form method="get" noValidate role="search" style={{ display: "flex", flexWrap: "wrap", gap: space.sm, alignItems: "center" }}>
        <div style={{ position: "relative", flex: "2 1 260px" }}>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" strokeWidth={2} strokeLinecap="round" style={{ stroke: color.muted, position: "absolute", left: 14, top: "50%", transform: "translateY(-50%)", pointerEvents: "none" }}>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <Input name="q" type="search" defaultValue={q} placeholder="Search name, IP, MAC, vendor, OS…" aria-label="Search devices" style={{ paddingLeft: 42 }} />
        </div>
        <div style={{ flex: "1 1 150px" }}>
          <Select
            name="status"
            label="Status"
            defaultValue={sp.status ?? ""}
            placeholder="Any status"
            submitOnChange
            options={[
              { value: "up", label: "Up" },
              { value: "down", label: "Down" },
              { value: "unknown", label: "Not checked" },
              { value: "paused", label: "Not monitored" },
              { value: "stale", label: "Not seen in 14+ days" },
              { value: "hidden", label: "Hidden" },
              { value: "hidden-mac", label: "Hidden by MAC address" },
              { value: "hidden-kind", label: "Hidden: type not monitored" },
            ]}
          />
        </div>
        <div style={{ flex: "1 1 150px" }}>
          <Select name="kind" label="Type" defaultValue={sp.kind ?? ""} placeholder="Any type" submitOnChange options={DEVICE_KINDS.map((k) => ({ value: k, label: kindLabels[k]! }))} />
        </div>
        <div style={{ flex: "1 1 150px" }}>
          <Select
            name="subnet"
            label="Subnet"
            defaultValue={sp.subnet ?? ""}
            placeholder="Any subnet"
            submitOnChange
            options={[...subnetList.map((x) => ({ value: String(x.id), label: x.name ? `${x.cidr} · ${x.name}` : x.cidr })), { value: "none", label: "Outside known subnets" }]}
          />
        </div>
        <div style={{ flex: "1 1 150px" }}>
          <Select
            name="source"
            label="Found by"
            defaultValue={sp.source ?? ""}
            placeholder="Any source"
            submitOnChange
            options={[
              { value: "scan", label: "Subnet scan" },
              { value: "ad", label: "Active Directory" },
              { value: "unifi", label: "UniFi" },
              { value: "snmp", label: "SNMP" },
              { value: "manual", label: "Added by hand" },
            ]}
          />
        </div>
        {tags.length || sp.tag ? (
          <div style={{ flex: "1 1 150px" }}>
            <Select
              name="tag"
              label="Tag"
              defaultValue={sp.tag ?? ""}
              placeholder="Any tag"
              submitOnChange
              options={[...tags.map((t) => ({ value: t.tag, label: `${t.tag} (${t.count})` })), ...(sp.tag && sp.tag !== "none" && !tags.some((t) => t.tag === sp.tag) ? [{ value: sp.tag, label: `${sp.tag} (0)` }] : []), { value: "none", label: "No tags" }]}
            />
          </div>
        ) : null}
        {filtered ? (
          <Button href="/devices" variant="ghost" style={{ flex: "none" }}>
            Clear filters
          </Button>
        ) : null}
      </form>

      <Panel pad={false}>
        {rows.length === 0 ? (
          <Empty title={filtered ? "No devices match" : "No devices yet"}>
            {filtered ? "Try a different search or clear the filters." : "Add a subnet to sweep, or add a device by hand below."}
          </Empty>
        ) : (
          <TableWrap>
            <thead>
              <tr>
                {head("status", "Status")}
                {head("name", "Device")}
                {head("ip", "Address")}
                {head("type", "Type")}
                {head("uplink", "Connected to")}
                {head("source", "Found by")}
                {head("response", "Response", "right")}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ d, uplinkName, uplinkHost, uplinkSys, uplinkIp }) => (
                <HoverRow key={d.id}>
                  <td style={td}>
                    <StatusPill status={d.status} paused={!d.monitored} hidden={Boolean(d.hidden)} />
                    {d.hidden ? <div style={{ ...s.small, fontSize: "0.76rem", marginTop: 4, whiteSpace: "nowrap" }}>{d.hidden === "mac" ? "By MAC address" : "Type not monitored"}</div> : null}
                    {!d.hidden && d.monitorOverride === true && skipKinds.includes(d.kind) ? <div style={{ ...s.small, fontSize: "0.76rem", marginTop: 4, whiteSpace: "nowrap" }}>Monitored anyway</div> : null}
                  </td>
                  <td style={{ ...td, minWidth: 180 }}>
                    <RowLink href={`/devices/${d.id}`}>
                      {displayName(d)}
                    </RowLink>
                    {d.hostname && d.hostname !== displayName(d) ? <div style={{ ...s.small, fontSize: "0.8rem" }}>{d.hostname}</div> : null}
                    {d.tags.length ? (
                      <div style={{ marginTop: 4 }}>
                        <TagList tags={d.tags} />
                      </div>
                    ) : null}
                  </td>
                  <td style={td}>
                    <div style={mono}>{d.ip}</div>
                    {others.get(d.id)?.map((ip) => (
                      <div key={ip} style={{ ...mono, fontSize: "0.76rem", color: color.muted }} title="Another address of this device">
                        + {ip}
                      </div>
                    ))}
                    {d.mac ? <div style={{ ...mono, fontSize: "0.76rem", color: color.muted }}>{d.mac}</div> : null}
                  </td>
                  <td style={{ ...td, minWidth: 170 }}>
                    <KindLabel kind={d.kind} sub={d.vendor} />
                  </td>
                  <td style={{ ...td, fontSize: "0.86rem" }}>
                    {d.uplinkDeviceId && uplinkIp ? (
                      <>
                        <Link href={`/devices/${d.uplinkDeviceId}`} style={{ color: color.link, textDecoration: "none" }}>
                          {uplinkName || uplinkHost?.split(".")[0] || uplinkSys || uplinkIp}
                        </Link>
                        {d.uplinkPort ? <div style={{ ...s.small, fontSize: "0.8rem" }}>{d.uplinkPort}</div> : null}
                      </>
                    ) : (
                      <span style={{ color: color.faint }}>—</span>
                    )}
                  </td>
                  <td style={td}>
                    <Sources sources={d.sources} />
                  </td>
                  <td style={{ ...td, textAlign: "right", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                    {d.status === "up" && d.monitored ? ms(d.latencyMs) : <span style={{ ...s.small, fontSize: "0.82rem" }}>{d.lastSeenAt ? `seen ${timeAgo(d.lastSeenAt, now)}` : "never seen"}</span>}
                  </td>
                </HoverRow>
              ))}
            </tbody>
          </TableWrap>
        )}
      </Panel>

      <div style={{ ...s.grid(360, space.lg), alignItems: "start" }}>
        <Panel title="Add a device by hand">
          <AddDeviceForm />
        </Panel>
        <Panel title="Tag devices">
          <BulkTag search={search} count={rows.length} filtered={filtered} suggestions={tags.map((t) => t.tag)} />
        </Panel>
        <Panel title="Clean up">
          <RemoveStale count={stale} />
        </Panel>
      </div>
    </Page>
  );
}

/** Sortable column header: a link that sorts by the column, arrow shows the current direction. */
function SortHeader({ label, href, active, desc, align }: { label: string; href: string; active: boolean; desc: boolean; align?: "right" }) {
  return (
    <th style={{ ...th, textAlign: align ?? "left", padding: 0 }} aria-sort={active ? (desc ? "descending" : "ascending") : "none"}>
      <Link
        href={href}
        scroll={false}
        title={`Sort by ${label.toLowerCase()}${active && !desc ? ", descending" : ""}`}
        style={{ display: "flex", alignItems: "center", justifyContent: align === "right" ? "flex-end" : "flex-start", gap: 4, padding: th.padding, color: active ? color.ink : "inherit", textDecoration: "none", whiteSpace: "nowrap" }}
      >
        {label}
        <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" style={{ flex: "none", opacity: active ? 1 : 0.35 }}>
          <path d="M6 2.5 9 6H3z" style={{ fill: active && !desc ? color.accentStrong : "currentColor", opacity: active && desc ? 0.3 : 1 }} />
          <path d="M6 9.5 3 6h6z" transform="translate(0 0.5)" style={{ fill: active && desc ? color.accentStrong : "currentColor", opacity: active && !desc ? 0.3 : 1 }} />
        </svg>
      </Link>
    </th>
  );
}
