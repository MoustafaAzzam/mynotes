import { type NextRequest, NextResponse } from "next/server";

import { callbackFailurePath, safeNext } from "@/lib/auth/redirect";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * PKCE code exchange for Google sign-in, email confirmation and password-reset links (T048;
 * research R13, R21). The session cookies set by the exchange travel on the redirect.
 *
 * A failure (provider error or cancelled consent, missing/expired/reused code, link opened in
 * another browser so the PKCE verifier cookie is absent) goes to the page for that flow
 * (`callbackFailurePath`): Google → `/login`, reset → `/auth/forgot-password`, sign-up
 * confirmation → `/auth/verify`, each explaining it and offering a retry. Only safe same-origin
 * `next` targets are followed.
 */
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<NextResponse> {
  const { searchParams, origin } = request.nextUrl;
  const next = safeNext(searchParams.get("next"));
  const failed = () =>
    NextResponse.redirect(new URL(callbackFailurePath(next, searchParams.get("via")), origin));

  const code = searchParams.get("code");
  if (searchParams.has("error") || searchParams.has("error_code") || !code) return failed();

  try {
    const { error } = await (await createSupabaseServerClient()).auth.exchangeCodeForSession(code);
    if (error) return failed();
  } catch {
    return failed();
  }

  return NextResponse.redirect(new URL(next, origin));
}
