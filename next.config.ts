/**
 * Self-hosted network monitor. Based on the Overhead Zero starter config, minus the /oz tracker
 * rewrites (this app runs on the LAN and never reports to the platform).
 *
 * - output: "standalone" is required by the standard Dockerfile.
 * - outputFileTracingIncludes copies the Drizzle migrations into the standalone build so the
 *   server can migrate the database on boot (src/instrumentation.ts).
 * - net-snmp, ldapts, postgres and ssh2 stay as plain Node packages (not bundled).
 */
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  outputFileTracingRoot: __dirname,
  turbopack: { root: __dirname },
  serverExternalPackages: ["net-snmp", "ldapts", "postgres", "ssh2"],
  outputFileTracingIncludes: {
    "/*": ["./drizzle/**/*"],
  },
};

export default nextConfig;
