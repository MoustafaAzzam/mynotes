"use client";

import { Loader2 } from "lucide-react";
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
import { useSession } from "@/lib/session-context";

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
 * If a different account signs in, `SessionProvider` reloads the page, and this overlay stays
 * up (as "A different account signed in") until it does, so the previous user's draft can't be
 * saved under the new account. If the reload doesn't happen (e.g. a "leave page?" prompt was
 * answered "Stay"), the overlay offers "Reload now" and "Sign out of the other account"; the
 * latter returns to the sign-in state so the previous account can sign in and save.
 */
export function SessionExpiredDialog() {
  const {
    user,
    sessionExpired,
    switchingAccount,
    clearSessionExpired,
    recheckSession,
    reloadNow,
    cancelSwitch,
  } = useSession();
  const [checking, setChecking] = useState(false);
  const [stillSignedOut, setStillSignedOut] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  // Remember the address: the user may already be null when the session is reported expired.
  // Updating a ref during render is idempotent here (same input, same value).
  const lastEmail = useRef("");
  if (user?.email) lastEmail.current = user.email;

  useEffect(() => {
    if (!sessionExpired || switchingAccount) return;
    const recheck = () => {
      if (document.visibilityState === "visible") void recheckSession();
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [sessionExpired, switchingAccount, recheckSession]);

  async function checkNow() {
    setChecking(true);
    setStillSignedOut(false);
    // recheckSession never rejects; false means there is still no usable session.
    const restored = await recheckSession();
    setChecking(false);
    setStillSignedOut(!restored);
  }

  async function signOutOther() {
    setCancelling(true);
    try {
      await cancelSwitch();
    } finally {
      setCancelling(false);
    }
  }

  if (switchingAccount) {
    return (
      <AlertDialog open>
        <AlertDialogContent onEscapeKeyDown={(event) => event.preventDefault()}>
          <AlertDialogHeader>
            <AlertDialogTitle>A different account signed in</AlertDialogTitle>
            <AlertDialogDescription>
              MyNotes is reloading for that account. To keep the previous account&apos;s unsaved
              work instead, sign the other account out and sign in again here.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Loader2 className="mx-auto size-6 animate-spin text-muted-foreground" aria-hidden />
          <div className="grid gap-2">
            <Button type="button" className="h-11 md:h-10" onClick={reloadNow}>
              Reload now
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11 md:h-10"
              disabled={cancelling}
              aria-busy={cancelling}
              onClick={() => void signOutOther()}
            >
              Sign out of the other account
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    );
  }

  return (
    <AlertDialog open={sessionExpired}>
      <AlertDialogContent onEscapeKeyDown={(event) => event.preventDefault()}>
        <AlertDialogHeader>
          <AlertDialogTitle>Session expired — sign in to continue</AlertDialogTitle>
          <AlertDialogDescription>
            For your security you were signed out. Sign in again to pick up where you left off.
            Anything you haven&apos;t saved is still here.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <LoginForm onSuccess={clearSessionExpired} defaultEmail={lastEmail.current} />
        {stillSignedOut ? <FormStatus>{MESSAGES.stillSignedOut}</FormStatus> : null}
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
      </AlertDialogContent>
    </AlertDialog>
  );
}
