import { type NextRequest, NextResponse } from "next/server";

import { safeNext } from "@/lib/auth/redirect";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * PKCE code exchange for Google sign-in, email confirmation and password-reset links (T048;
 * research R13, R21). The session cookies set by the exchange travel on the redirect.
 *
 * Every failure (provider error, missing/expired/reused code, link opened in another browser
 * so the PKCE verifier cookie is absent) goes to `/auth/verify?error=link_invalid`, which
 * explains it and offers a new link. Only safe same-origin `next` targets are followed.
 */
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams, origin } = request.nextUrl;
  const invalid = NextResponse.redirect(new URL("/auth/verify?error=link_invalid", origin));

  const code = searchParams.get("code");
  if (searchParams.has("error") || searchParams.has("error_code") || !code) return invalid;

  try {
    const { error } = await createSupabaseServerClient().auth.exchangeCodeForSession(code);
    if (error) return invalid;
  } catch {
    return invalid;
  }

  return NextResponse.redirect(new URL(safeNext(searchParams.get("next")), origin));
}
