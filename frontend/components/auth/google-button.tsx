"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { callbackUrl } from "@/lib/auth/redirect";
import { MESSAGES } from "@/lib/auth/messages";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/** "Continue with Google" (FR-AUTH-03): PKCE redirect through `/auth/callback` (T046). */
export function GoogleButton({
  next,
  onError,
}: {
  next: string;
  onError: (message: string | null) => void;
}) {
  const [pending, setPending] = useState(false);

  async function start() {
    onError(null);
    setPending(true);
    try {
      const { error } = await getSupabaseBrowserClient().auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: callbackUrl(window.location.origin, next) },
      });
      // On success the browser is already leaving for Google; keep the button disabled.
      if (error) {
        onError(MESSAGES.googleFailed);
        setPending(false);
      }
    } catch {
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
      Continue with Google
    </Button>
  );
}
