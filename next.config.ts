/**
 * Self-hosted network monitor. Based on the Overhead Zero starter config, minus the /oz tracker
 * rewrites (this app runs on the LAN and never reports to the platform).
 *
 * - output: "standalone" is required by the standard Dockerfile.
 * - outputFileTracingIncludes copies the Drizzle migrations into the standalone build so the
 *   server can migrate the database on boot (src/instrumentation.ts).
 * - net-snmp, ldapts, postgres, ssh2 and nodemailer stay as plain Node packages (not bundled).
 */
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  outputFileTracingRoot: __dirname,
  turbopack: { root: __dirname },
  serverExternalPackages: ["net-snmp", "ldapts", "postgres", "ssh2", "nodemailer"],
  outputFileTracingIncludes: {
    "/*": ["./drizzle/**/*"],
  },
  // Setup scripts in public/scripts (Settings → Hyper-V hosts): readable in the browser instead of
  // an unknown binary download. The download link still saves them as files.
  async headers() {
    return [{ source: "/scripts/:file*", headers: [{ key: "Content-Type", value: "text/plain; charset=utf-8" }, { key: "X-Content-Type-Options", value: "nosniff" }] }];
  },
};

export default nextConfig;
