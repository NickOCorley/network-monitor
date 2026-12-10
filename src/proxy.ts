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
  // Everything except the login page, the health check and static files.
  matcher: ["/((?!login|api/oz/health|_next/|icon.svg|favicon.ico).*)"],
};
