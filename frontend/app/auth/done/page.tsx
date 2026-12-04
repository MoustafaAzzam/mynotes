import type { Metadata } from "next";
import Link from "next/link";

import { AuthCard } from "@/components/auth/auth-card";

export const metadata: Metadata = { title: "Signed in" };

/**
 * `/auth/done` (T055 review): where a Google sign-in started from the session-expired dialog
 * ends, in its own tab. The original tab picks up the session when it regains focus.
 */
export default function DonePage() {
  return (
    <AuthCard
      title="You're signed in"
      description="Go back to your other MyNotes tab to carry on where you left off. You can close this tab."
    >
      <Link
        href="/app"
        className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      >
        Or open MyNotes here
      </Link>
    </AuthCard>
  );
}
