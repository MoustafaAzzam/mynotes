"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { MESSAGES } from "@/lib/auth/messages";
import { callbackUrl } from "@/lib/auth/redirect";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/**
 * "Continue with Google" (FR-AUTH-03): PKCE redirect through `/auth/callback` (T046).
 *
 * `newTab` (session-expired dialog) opens Google in a new tab, so the page with the unsaved
 * draft stays put; the new tab ends on `/auth/done` and this tab picks the session up when it
 * regains focus (`SessionProvider.recheckSession`).
 */
export function GoogleButton({
  next,
  onError,
  newTab = false,
}: {
  next: string;
  onError: (message: string | null) => void;
  newTab?: boolean;
}) {
  const [pending, setPending] = useState(false);

  // Back from Google's consent page can restore this page from the bfcache with the button
  // still disabled; re-enable it.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setPending(false);
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  async function start() {
    onError(null);
    setPending(!newTab);
    // Open the tab inside the click, before any await, so popup blockers allow it.
    const tab = newTab ? window.open("", "_blank") : null;
    if (newTab && !tab) {
      onError(MESSAGES.googleFailed);
      return;
    }
    try {
      const { data, error } = await getSupabaseBrowserClient().auth.signInWithOAuth({
        provider: "google",
        options: {
          redirectTo: callbackUrl(window.location.origin, next, "google"),
          ...(tab ? { skipBrowserRedirect: true } : {}),
        },
      });
      if (error || (tab && !data.url)) throw error ?? new Error("no url");
      if (tab) {
        tab.opener = null;
        tab.location.href = data.url;
      }
      // Otherwise the browser is already leaving for Google; keep the button disabled.
    } catch {
      tab?.close();
      onError(MESSAGES.googleFailed);
      setPending(false);
    }
  }

  return (
    <Button
      type="button"
      variant="outline"
      className="h-11 w-full md:h-10"
      disabled={pending}
      aria-busy={pending}
      onClick={() => void start()}
    >
      {newTab ? "Continue with Google (new tab)" : "Continue with Google"}
    </Button>
  );
}
