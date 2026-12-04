/**
 * Safe post-auth redirects (T048; research R13, R21).
 *
 * `next` comes from the URL, so it is attacker-controlled. Only same-origin paths under `/app`
 * and the password-reset page are allowed; anything else falls back to `/app`. Paths that the
 * URL parser would rewrite (`..`, `%2e%2e`, backslashes) are refused rather than normalised.
 */
export const DEFAULT_NEXT = "/app";

const PROBE_ORIGIN = "http://next.invalid";
/** `/auth/done` is where a Google sign-in started from the session-expired dialog ends. */
const EXACT_ALLOWED = new Set(["/app", "/auth/reset-password", "/auth/done"]);

export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith("/") || next.startsWith("//")) return DEFAULT_NEXT;
  // Backslashes and control characters are treated as slashes or dropped by browsers.
  if (/[\\\u0000-\u001f\u007f]/.test(next)) return DEFAULT_NEXT;

  let url: URL;
  try {
    url = new URL(next, PROBE_ORIGIN);
  } catch {
    return DEFAULT_NEXT;
  }
  if (url.origin !== PROBE_ORIGIN) return DEFAULT_NEXT;

  // The raw path must already be normalised: dot segments are refused, not resolved.
  const rawPath = next.split(/[?#]/, 1)[0];
  if (url.pathname !== rawPath) return DEFAULT_NEXT;

  const allowed = EXACT_ALLOWED.has(url.pathname) || url.pathname.startsWith("/app/");
  return allowed ? `${url.pathname}${url.search}` : DEFAULT_NEXT;
}

export const RESET_PASSWORD_PATH = "/auth/reset-password";

/**
 * The `/auth/callback` URL that email links and Google sign-in return to. `via=google` lets
 * the callback send a failed Google sign-in back to `/login` rather than to the email-link page.
 */
export function callbackUrl(origin: string, next: string, via?: "google"): string {
  const params = new URLSearchParams({ next: safeNext(next) });
  if (via) params.set("via", via);
  return `${origin}/auth/callback?${params}`;
}

/** Where `/auth/callback` sends a link it could not use, by the flow that produced it. */
export function callbackFailurePath(next: string, via: string | null): string {
  if (via === "google") return `/login?${new URLSearchParams({ error: "google", next })}`;
  if (next === RESET_PASSWORD_PATH) return "/auth/forgot-password?error=link_invalid";
  return "/auth/verify?error=link_invalid";
}
