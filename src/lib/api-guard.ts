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
