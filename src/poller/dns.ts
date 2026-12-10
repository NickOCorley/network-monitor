/** DNS lookups against the domain's DNS servers (DNS_SERVERS), so reverse lookups see AD-registered names. */
import { Resolver } from "node:dns/promises";
import { config } from "@/lib/config";

let resolver: Resolver | null = null;
let resolverKey = "";

function getResolver(): Resolver {
  const servers = config.dnsServers;
  const key = servers.join(",");
  if (!resolver || key !== resolverKey) {
    resolver = new Resolver({ timeout: 2000, tries: 2 });
    if (servers.length) resolver.setServers(servers);
    resolverKey = key;
  }
  return resolver;
}

export async function reverseLookup(ip: string): Promise<string | null> {
  try {
    const names = await getResolver().reverse(ip);
    return names[0]?.toLowerCase().replace(/\.$/, "") ?? null;
  } catch {
    return null;
  }
}

export async function forwardLookup(name: string): Promise<string | null> {
  try {
    const ips = await getResolver().resolve4(name);
    return ips[0] ?? null;
  } catch {
    return null;
  }
}
