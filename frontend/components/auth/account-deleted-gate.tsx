"use client";

import { useEffect } from "react";

import { getApiClient } from "@/lib/api";
import { leaveDeletedAccount } from "@/lib/auth/leave-deleted-account";
import { useSession } from "@/lib/session-context";

/**
 * Leaves the app once the API answers 401 ACCOUNT_DELETED (US6; research R4, R11). That happens
 * when the account's deletion was requested, e.g. in another tab, or when the user signs in
 * again before the deletion job has removed the identity. See `leaveDeletedAccount`.
 */
export function AccountDeletedGate() {
  const { signOut } = useSession();

  useEffect(() => {
    const unsubscribe = getApiClient().onAccountDeleted(() => {
      void leaveDeletedAccount(signOut);
    });
    return () => {
      unsubscribe();
    };
  }, [signOut]);

  return null;
}
