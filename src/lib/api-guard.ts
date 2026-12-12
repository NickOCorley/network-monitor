/** Shared checks for the portal's own JSON API routes. */
import { currentUser, type User } from "@/lib/auth";

export const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * The signed-in user, or a response to send back instead. Requests that change something must come
 * from the portal's own pages (same Origin), so another site can't drive a terminal.
 */
export async function apiUser(req: Request): Promise<User | Response> {
  const user = await currentUser();
  if (!user) return json({ error: "Sign in again." }, 401);
  if (req.method !== "GET" && req.method !== "HEAD") {
    const origin = req.headers.get("origin");
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
    if (!origin || !host || new URL(origin).host !== host) return json({ error: "Blocked: request from another site." }, 403);
  }
  return user;
}

/**
 * For the read-only API (/api/metrics, /api/v1/…): a valid API token (Authorization: Bearer …), or a
 * signed-in session so the links work from a browser. GET only.
 */
export async function apiReader(req: Request): Promise<{ via: "token" | "session"; name: string } | Response> {
  if (req.method !== "GET" && req.method !== "HEAD") return json({ error: "Read only." }, 405);
  if (req.headers.get("authorization")) {
    const { checkApiToken } = await import("@/lib/api-tokens");
    const name = await checkApiToken(req);
    if (name === null) return new Response(JSON.stringify({ error: "Invalid or revoked API token." }), { status: 401, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "WWW-Authenticate": 'Bearer realm="network-monitor"' } });
    return { via: "token", name };
  }
  const user = await currentUser();
  if (!user) return new Response(JSON.stringify({ error: "Send an API token: Authorization: Bearer <token>. Make one in Settings → API and metrics." }), { status: 401, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "WWW-Authenticate": 'Bearer realm="network-monitor"' } });
  return { via: "session", name: user.username };
}
