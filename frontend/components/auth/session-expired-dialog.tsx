"use client";

import { useEffect, useRef, useState } from "react";

import { LoginForm } from "@/components/auth/login-form";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { MESSAGES } from "@/lib/auth/messages";
import { type RecheckResult, useSession } from "@/lib/session-context";

/**
 * "Session expired — sign in to continue" (T052; ui-states #17; research R13).
 *
 * Opens when the API client reports 401 after one refresh. It is an overlay: the page below
 * (and any unsaved draft in memory) stays mounted. It can't be dismissed without signing in,
 * which works three ways without leaving the page:
 * - with a password, inline;
 * - with Google in a new tab (for accounts without a password), picked up when this tab
 *   regains focus or on "I've signed in in another tab";
 * - by signing in in any other tab, picked up the same way.
 *
 * If a *different* account signs in, `AccountSwitchGate` replaces the whole page and reloads:
 * the previous account's unsaved work is dropped rather than risk it reaching the new account
 * (T055 review round 3).
 */
export function SessionExpiredDialog() {
  const { user, sessionExpired } = useSession();
  // A new body per opening, so feedback never carries over, even when the dialog reopens
  // during the previous close animation (when the old instance is still mounted).
  const [opening, setOpening] = useState(0);
  useEffect(() => {
    if (sessionExpired) setOpening((n) => n + 1);
  }, [sessionExpired]);
  // Remember the address: the user may already be null when the session is reported expired.
  // Updating a ref during render is idempotent here (same input, same value).
  const lastEmail = useRef("");
  if (user?.email) lastEmail.current = user.email;

  return (
    <AlertDialog open={sessionExpired}>
      <AlertDialogContent onEscapeKeyDown={(event) => event.preventDefault()}>
        <ExpiredContent key={opening} defaultEmail={lastEmail.current} />
      </AlertDialogContent>
    </AlertDialog>
  );
}

const RECHECK_FEEDBACK: Record<Exclude<RecheckResult, "restored">, string> = {
  signedOut: MESSAGES.stillSignedOut,
  error: MESSAGES.network,
};

function ExpiredContent({ defaultEmail }: { defaultEmail: string }) {
  const { clearSessionExpired, recheckSession } = useSession();
  const [checking, setChecking] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    const recheck = () => {
      if (document.visibilityState === "visible") void recheckSession();
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [recheckSession]);

  async function checkNow() {
    setChecking(true);
    setFeedback(null);
    // recheckSession never rejects.
    const result = await recheckSession();
    setChecking(false);
    if (result !== "restored") setFeedback(RECHECK_FEEDBACK[result]);
  }

  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Session expired — sign in to continue</AlertDialogTitle>
        <AlertDialogDescription>
          For your security you were signed out. Sign in again to pick up where you left off.
          Anything you haven&apos;t saved is still here.
        </AlertDialogDescription>
      </AlertDialogHeader>
      <LoginForm onSuccess={clearSessionExpired} defaultEmail={defaultEmail} />
      {/* Live region exists before its text changes, so screen readers announce it. */}
      <div role="status" className="empty:hidden">
        {feedback ? (
          <p className="rounded-md border border-border bg-muted px-3 py-2 text-sm">{feedback}</p>
        ) : null}
      </div>
      <Button
        type="button"
        variant="ghost"
        className="h-11 md:h-9"
        disabled={checking}
        aria-busy={checking}
        onClick={() => void checkNow()}
      >
        I&apos;ve signed in in another tab
      </Button>
    </>
  );
}
