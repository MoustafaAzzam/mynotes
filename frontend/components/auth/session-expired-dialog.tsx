"use client";

import { useRef } from "react";

import { LoginForm } from "@/components/auth/login-form";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useSession } from "@/lib/session-context";

/**
 * "Session expired — sign in to continue" (T052; ui-states #17; research R13).
 *
 * Opens when the API client reports 401 after one refresh. It is an overlay: the page below
 * (and any unsaved draft in memory) stays mounted, and signing in here closes it so the user
 * can retry. It cannot be dismissed without signing in. If a different account signs in, the
 * session provider reloads the page instead (`SessionProvider`, account-switch guard).
 */
export function SessionExpiredDialog() {
  const { user, sessionExpired, clearSessionExpired } = useSession();
  // Remember the address: the user may already be null when the session is reported expired.
  // Updating a ref during render is idempotent here (same input, same value).
  const lastEmail = useRef("");
  if (user?.email) lastEmail.current = user.email;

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
      </AlertDialogContent>
    </AlertDialog>
  );
}
