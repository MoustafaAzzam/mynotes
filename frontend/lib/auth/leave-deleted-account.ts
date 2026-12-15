"use client";

/**
 * Leave the app for good once the account is deleted (US6; research R11; US6 review). One path
 * for both callers, the delete dialog after its 202 and `AccountDeletedGate` on any 401
 * ACCOUNT_DELETED, so they never race each other: a second call joins the first.
 *
 * 1. The page is marked as leaving: the unsaved-changes guard lets it go without asking, and
 *    the "session expired" dialog stays closed while queries fail without a session.
 * 2. The session is ended in this browser, waiting at most `SIGN_OUT_TIMEOUT_MS` (a stalled
 *    connection or auth lock must not keep the user here). If that fails or times out, its
 *    cookies are removed directly: with a session left, the middleware would send `/login`
 *    straight back to `/app`, where the API refuses the account again, and the page would
 *    bounce forever.
 * 3. A full page load to the login page drops every cached screen; the page says why.
 */
import { forceLeave } from "@/lib/navigation/forced-leave";

export const ACCOUNT_DELETED_LOGIN = "/login?error=account_deleted";
export const SIGN_OUT_TIMEOUT_MS = 3000;

let leaving: Promise<void> | null = null;

/** Remove the Supabase session cookies (`sb-…`, including chunked ones) from this site. */
export function clearSessionCookies(): void {
  for (const pair of document.cookie.split(";")) {
    const name = pair.split("=")[0]?.trim();
    if (name?.startsWith("sb-")) {
      document.cookie = `${name}=; Max-Age=0; path=/; SameSite=Lax`;
    }
  }
}

function timeout(ms: number): Promise<never> {
  return new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms));
}

export function leaveDeletedAccount(signOut: () => Promise<void>): Promise<void> {
  leaving ??= (async () => {
    forceLeave();
    try {
      await Promise.race([signOut(), timeout(SIGN_OUT_TIMEOUT_MS)]);
    } catch {
      clearSessionCookies();
    }
    window.location.replace(ACCOUNT_DELETED_LOGIN);
  })();
  return leaving;
}

/** Tests only. */
export function resetLeaveDeletedAccount(): void {
  leaving = null;
}
