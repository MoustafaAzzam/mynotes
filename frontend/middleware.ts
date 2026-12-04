import { type NextRequest, NextResponse } from "next/server";

import { safeNext } from "@/lib/auth/redirect";
import { updateSession } from "@/lib/supabase/middleware";

/**
 * Session refresh + route protection (T034; research R13, R21).
 *
 * - Every matched request refreshes the Supabase session cookies.
 * - `/app/**` requires a session; otherwise → `/login?next=<path>`.
 * - `/login` and `/signup` send signed-in users on to a safe `next`, or `/app`.
 *
 * This is a UX guard only. The API enforces authentication on every request (Art. III.1).
 */
const PROTECTED_PREFIX = "/app";
const AUTH_PAGES = new Set(["/login", "/signup"]);

function redirectWithCookies(url: URL, from: NextResponse): NextResponse {
  const redirect = NextResponse.redirect(url);
  for (const cookie of from.cookies.getAll()) {
    redirect.cookies.set(cookie);
  }
  return redirect;
}

export async function middleware(request: NextRequest): Promise<NextResponse> {
  const { response, user } = await updateSession(request);
  const { pathname, search } = request.nextUrl;

  const isProtected = pathname === PROTECTED_PREFIX || pathname.startsWith(`${PROTECTED_PREFIX}/`);
  if (isProtected && !user) {
    const login = new URL("/login", request.url);
    login.searchParams.set("next", `${pathname}${search}`);
    return redirectWithCookies(login, response);
  }

  if (AUTH_PAGES.has(pathname) && user) {
    const next = safeNext(request.nextUrl.searchParams.get("next"));
    return redirectWithCookies(new URL(next, request.url), response);
  }

  return response;
}

export const config = {
  // Everything except Next internals and static files.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
