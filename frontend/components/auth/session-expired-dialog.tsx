"use client";

import { useEffect, useRef, useState } from "react";

import { FormStatus } from "@/components/auth/form-parts";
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
 * If a *different* account signs in, `SessionProvider` reloads the page and this overlay turns
 * into a permanent cover with a single "Reload" button: the previous account's unsaved work is
 * dropped rather than risk it reaching the new account (T055 review round 3).
 */
export function SessionExpiredDialog() {
  const { user, sessionExpired, switchingAccount, reloadNow } = useSession();
  // Remember the address: the user may already be null when the session is reported expired.
  // Updating a ref during render is idempotent here (same input, same value).
  const lastEmail = useRef("");
  if (user?.email) lastEmail.current = user.email;

  if (switchingAccount) {
    return (
      <AlertDialog open>
        <AlertDialogContent onEscapeKeyDown={(event) => event.preventDefault()}>
          <AlertDialogHeader>
            <AlertDialogTitle>A different account signed in</AlertDialogTitle>
            <AlertDialogDescription>
              Someone signed in to another MyNotes account in this browser. To keep each
              account&apos;s notes private, this page has to reload, and unsaved changes on it are
              lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Button type="button" className="h-11 md:h-10" onClick={reloadNow}>
            Reload
          </Button>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  return (
    <AlertDialog open={sessionExpired}>
      <AlertDialogContent onEscapeKeyDown={(event) => event.preventDefault()}>
        {/* Rendered only while open, so its feedback state starts fresh every time. */}
        <ExpiredContent defaultEmail={lastEmail.current} />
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
      {feedback ? <FormStatus>{feedback}</FormStatus> : null}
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
