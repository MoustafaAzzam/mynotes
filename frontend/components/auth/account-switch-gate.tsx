"use client";

import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session-context";

/**
 * Account-switch cover (T052; T055 review rounds 3–4). When another account signs in without
 * a sign-out in this tab, the whole page is replaced (its components unmount, so no query or
 * draft keeps running under the new account) and the browser reloads. If a "leave page?"
 * prompt cancels the reload, Reload tries again. Unsaved changes are lost by design.
 */
export function AccountSwitchGate({ children }: { children: ReactNode }) {
  const { switchingAccount, reloadNow } = useSession();
  if (!switchingAccount) return <>{children}</>;
  return (
    <main
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="account-switch-title"
      aria-describedby="account-switch-desc"
      className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center"
    >
      <h1 id="account-switch-title" className="text-xl font-semibold tracking-tight">
        A different account signed in
      </h1>
      <p id="account-switch-desc" className="max-w-sm text-sm text-muted-foreground">
        Someone signed in to another MyNotes account in this browser. To keep each account&apos;s
        notes private, this page has to reload, and unsaved changes on it are lost.
      </p>
      <Button type="button" className="h-11 md:h-10" autoFocus onClick={reloadNow}>
        Reload
      </Button>
    </main>
  );
}
