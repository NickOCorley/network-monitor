/** Downloads the portal's HTTPS certificate (with any intermediates), e.g. to trust a self-signed one. Never the key. */
import { apiUser, json } from "@/lib/api-guard";
import { certificatePem, readCertificate } from "@/lib/tls";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const user = await apiUser(req);
  if (user instanceof Response) return user;
  const [pem, info] = await Promise.all([certificatePem(), readCertificate()]);
  if (!pem || !info) return json({ error: "No certificate." }, 404);
  const name = info.subject.replace(/^\*\./, "wildcard.").replace(/[^\w.-]+/g, "_") || "network-monitor";
  return new Response(pem, {
    headers: { "Content-Type": "application/x-pem-file", "Content-Disposition": `attachment; filename="${name}.crt"`, "Cache-Control": "no-store" },
  });
}
