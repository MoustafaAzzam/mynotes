import "server-only";

import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";

import { config } from "@/lib/config";

/**
 * Server Supabase client for Server Components, Route Handlers and Server Actions — AUTH ONLY
 * (T033; Art. III.3). Create one per request; never share it between users.
 * Async since Next.js 15, where `cookies()` returns a promise.
 */
export async function createSupabaseServerClient(): Promise<SupabaseClient> {
  const cookieStore = await cookies();
  return createServerClient(config.supabaseUrl, config.supabasePublishableKey, {
    auth: { flowType: "pkce" },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component, where cookies are read-only. The middleware
          // refreshes the session on every request, so this is safe to ignore.
        }
      },
    },
  });
}
