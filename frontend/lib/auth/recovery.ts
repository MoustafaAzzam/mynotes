/**
 * Was this session just created from an email link (T050; T055 review)? The reset-password
 * page only offers its form then. The auth server enforces the same rule itself
 * (`require_current_password`): a normal session can't change the password without the
 * current one, so this check is UX, not the security boundary.
 */
const EMAIL_LINK_METHODS = new Set(["recovery", "otp", "magiclink"]);
/** Same as the email link lifetime (`otp_expiry`). */
export const RECOVERY_WINDOW_SECONDS = 60 * 60;

interface AmrEntry {
  method?: unknown;
  timestamp?: unknown;
}

/** Reads `amr` from an access token that the caller has already validated (`getUser`). */
export function isRecentEmailLinkSession(
  accessToken: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const payload = accessToken?.split(".")[1];
  if (!payload) return false;
  let amr: unknown;
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    amr = (JSON.parse(json) as { amr?: unknown }).amr;
  } catch {
    return false;
  }
  if (!Array.isArray(amr)) return false;
  return (amr as AmrEntry[]).some(
    (entry) =>
      typeof entry.method === "string" &&
      EMAIL_LINK_METHODS.has(entry.method) &&
      typeof entry.timestamp === "number" &&
      nowSeconds - entry.timestamp <= RECOVERY_WINDOW_SECONDS,
  );
}
