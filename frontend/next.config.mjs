/**
 * Security headers and CSP (T039; research R14).
 *
 * - default-src 'self'; connect-src = self + API + Supabase (auth); img-src adds blob:, data:
 *   and Supabase Storage (signed URLs); frame-ancestors 'none'.
 * - script-src needs 'unsafe-inline' because Next.js 14 and next-themes emit inline
 *   bootstrap scripts; a nonce-based CSP would make every page dynamic. 'unsafe-eval' is added
 *   only in development (React Refresh). Rich text is never rendered as raw HTML (research R6),
 *   so the main XSS path is closed independently of the CSP.
 */
const isDev = process.env.NODE_ENV !== "production";

function origin(value, name) {
  try {
    return new URL(value).origin;
  } catch {
    throw new Error(`${name} must be an absolute URL (see frontend/.env.example)`);
  }
}

const apiOrigin = origin(process.env.NEXT_PUBLIC_API_BASE_URL ?? "", "NEXT_PUBLIC_API_BASE_URL");
const supabaseOrigin = origin(
  process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
  "NEXT_PUBLIC_SUPABASE_URL",
);

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  `img-src 'self' blob: data: ${supabaseOrigin}`,
  "font-src 'self' data:",
  `connect-src 'self' ${apiOrigin} ${supabaseOrigin}${isDev ? " ws: http://localhost:*" : ""}`,
  `media-src 'self' blob: ${supabaseOrigin}`,
  "object-src 'none'",
  "base-uri 'self'",
  `form-action 'self' ${supabaseOrigin}`,
  "frame-ancestors 'none'",
  // Only when the backends are HTTPS: a local production build (E2E) talks to http://localhost.
  ...(!isDev && apiOrigin.startsWith("https:") && supabaseOrigin.startsWith("https:")
    ? ["upgrade-insecure-requests"]
    : []),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ...(isDev
    ? []
    : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" }]),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
