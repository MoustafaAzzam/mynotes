"use client";

import { useEffect, useRef } from "react";

import { getApiClient } from "@/lib/api";
import { useSession } from "@/lib/session-context";

export const ACCOUNT_DELETED_LOGIN = "/login?error=account_deleted";

/**
 * Signs out once the API answers 401 ACCOUNT_DELETED (US6; research R4, R11). That happens
 * when the account's deletion was requested, e.g. in another tab, or when the user signs in
 * again before the deletion job has removed the identity. A full page load to the login page
 * drops every cached screen, and the login page says why.
 */
export function AccountDeletedGate() {
  const { signOut } = useSession();
  const handled = useRef(false);

  useEffect(() => {
    const unsubscribe = getApiClient().onAccountDeleted(() => {
      if (handled.current) return;
      handled.current = true;
      void signOut()
        .catch(() => undefined) // leave anyway: the API refuses this account
        .finally(() => window.location.replace(ACCOUNT_DELETED_LOGIN));
    });
    return () => {
      unsubscribe();
    };
  }, [signOut]);

  return null;
}
