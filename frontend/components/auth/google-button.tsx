"use client";

import { useEffect, useRef, useState } from "react";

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
  // One sign-in at a time: a second call would replace the single PKCE verifier cookie and
  // break the first tab's code exchange.
  const inFlight = useRef(false);
  /** New-tab mode: a Google tab is open; starting again would cancel it (one PKCE verifier). */
  const [tabOpen, setTabOpen] = useState(false);

  // Back from Google's consent page can restore this page from the bfcache with the button
  // still disabled; re-enable it.
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        inFlight.current = false;
        setPending(false);
      }
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  async function start() {
    if (inFlight.current) return;
    onError(null);
    // Open the tab inside the click, before any await, so popup blockers allow it.
    const tab = newTab ? window.open("", "_blank") : null;
    if (newTab && !tab) {
      setTabOpen(false);
      onError(MESSAGES.popupBlocked);
      return;
    }
    inFlight.current = true;
    setPending(true);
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
        // This page stays; allow another attempt (e.g. the user closed that tab), but say
        // that it replaces the open one.
        inFlight.current = false;
        setPending(false);
        setTabOpen(true);
      }
      // Otherwise the browser is already leaving for Google; keep the button disabled.
    } catch {
      tab?.close();
      setTabOpen(false);
      onError(MESSAGES.googleFailed);
      inFlight.current = false;
      setPending(false);
    }
  }

  const button = (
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
  if (!newTab) return button;
  return (
    <div className="grid gap-1.5">
      {button}
      {/* Live region exists before its text changes, so screen readers announce it. */}
      <p role="status" className="text-xs text-muted-foreground empty:hidden">
        {tabOpen ? MESSAGES.googleTabOpen : null}
      </p>
    </div>
  );
}
