import type { Metadata } from "next";
import Link from "next/link";

import { AuthCard, BackToSignIn } from "@/components/auth/auth-card";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { Button } from "@/components/ui/button";
import { isRecentEmailLinkSession } from "@/lib/auth/recovery";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Choose a new password" };
export const dynamic = "force-dynamic";

/**
 * `/auth/reset-password` (T050; FR-AUTH-05). Reached from the recovery email through
 * `/auth/callback`, which signs the user in. The form is offered only to a session that was
 * just created from that link. An ordinary signed-in session (someone at an unlocked browser)
 * is not enough, and the auth server refuses it too (`require_current_password`).
 */
export default async function ResetPasswordPage() {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  // getUser() has just validated this session's token with the auth server.
  const {
    data: { session },
  } = user ? await supabase.auth.getSession() : { data: { session: null } };

  if (!user || !isRecentEmailLinkSession(session?.access_token)) {
    return (
      <AuthCard
        title="This reset link has expired"
        description="Reset links work once and expire after an hour, and this page only works when opened from one. Request a new link to continue."
        footer={<BackToSignIn />}
      >
        <Button asChild className="h-11 w-full md:h-10">
          <Link href="/auth/forgot-password">Request a new link</Link>
        </Button>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Choose a new password"
      description={<>For {user.email}. You&apos;ll stay signed in on this device.</>}
    >
      <ResetPasswordForm />
    </AuthCard>
  );
}
