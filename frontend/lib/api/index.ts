"use client";

import { ApiClient } from "@/lib/api/client";
import { config } from "@/lib/config";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/**
 * The browser's API client: tokens come from the Supabase session (auth only, Art. III.3).
 */
let apiClient: ApiClient | undefined;

export function getApiClient(): ApiClient {
  apiClient ??= new ApiClient({
    baseUrl: config.apiBaseUrl,
    auth: {
      async getAccessToken() {
        const { data } = await getSupabaseBrowserClient().auth.getSession();
        return data.session?.access_token ?? null;
      },
      async refresh() {
        const { data, error } = await getSupabaseBrowserClient().auth.refreshSession();
        if (error) return null;
        return data.session?.access_token ?? null;
      },
    },
  });
  return apiClient;
}

export { ApiClient, ApiError } from "@/lib/api/client";
export type { ApiErrorKind, ApiResponse, ErrorCode, FieldError } from "@/lib/api/client";
