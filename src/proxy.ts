import { NextResponse, type NextRequest } from "next/server";

import { SESSION_COOKIE } from "@/lib/session-cookie";

// Fast first gate: no session cookie, no portal. The real check (signature, expiry) happens in
// requireUser() on every page and server action.
export function proxy(request: NextRequest) {
  if (!request.cookies.has(SESSION_COOKIE)) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  return NextResponse.next();
}

export const config = {
  // Everything except the login and first-run setup pages, the health check, the icons, and the
  // read-only API, which takes API tokens instead of the cookie and checks them itself (apiReader).
  matcher: ["/((?!login|setup|api/oz/health|api/metrics$|api/v1/|_next/|icon.svg|apple-icon.png|favicon.ico).*)"],
};
