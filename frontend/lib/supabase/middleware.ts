import { createServerClient } from "@supabase/ssr";
import type { User } from "@supabase/supabase-js";
import { type NextRequest, NextResponse } from "next/server";

import { config } from "@/lib/config";

/**
 * Refreshes the Supabase session cookies for this request (T033; research R13) and returns the
 * response that carries them, plus the verified user (or null). AUTH ONLY.
 */
export async function updateSession(
  request: NextRequest,
): Promise<{ response: NextResponse; user: User | null }> {
  let response = NextResponse.next({ request });

  const supabase = createServerClient(config.supabaseUrl, config.supabasePublishableKey, {
    auth: { flowType: "pkce" },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value);
        }
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  // getUser() validates the session with the auth server (getSession() would trust the cookie).
  const {
    data: { user },
  } = await supabase.auth.getUser();

  return { response, user };
}
