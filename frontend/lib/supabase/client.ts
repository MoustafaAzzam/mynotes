"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

import { config } from "@/lib/config";

/**
 * Browser Supabase client — AUTH ONLY (T033; Art. III.3).
 * Never call `.from()`, `.rpc()` or `.storage` with it: application data goes through the
 * FastAPI API (`lib/api/client.ts`). Sessions live in cookies (`@supabase/ssr`, PKCE flow).
 */
let browserClient: SupabaseClient | undefined;

export function getSupabaseBrowserClient(): SupabaseClient {
  browserClient ??= createBrowserClient(config.supabaseUrl, config.supabasePublishableKey, {
    auth: { flowType: "pkce" },
  });
  return browserClient;
}
