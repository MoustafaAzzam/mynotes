import { z } from "zod";

/**
 * Validated public configuration (T032; research R18).
 *
 * Next.js inlines `process.env.NEXT_PUBLIC_*` at build time only when each variable is
 * referenced literally, so every key is read explicitly below. Parsing runs when this module
 * is first imported (the root layout imports it), so a build or start with missing or
 * malformed values fails immediately instead of producing a broken app.
 */
const schema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url({ protocol: /^https?$/ }),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: z.string().min(1),
  NEXT_PUBLIC_API_BASE_URL: z.url({ protocol: /^https?$/ }),
});

const parsed = schema.safeParse({
  NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  NEXT_PUBLIC_API_BASE_URL: process.env.NEXT_PUBLIC_API_BASE_URL,
});

if (!parsed.success) {
  const fields = parsed.error.issues.map((issue) => issue.path.join(".")).join(", ");
  throw new Error(
    `Invalid public configuration: ${fields}. Copy frontend/.env.example to .env.local and fill it in.`,
  );
}

export const config = {
  supabaseUrl: parsed.data.NEXT_PUBLIC_SUPABASE_URL.replace(/\/+$/, ""),
  supabasePublishableKey: parsed.data.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  apiBaseUrl: parsed.data.NEXT_PUBLIC_API_BASE_URL.replace(/\/+$/, ""),
} as const;

export type PublicConfig = typeof config;
