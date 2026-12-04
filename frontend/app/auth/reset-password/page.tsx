import type { Metadata } from "next";
import Link from "next/link";

import { AuthCard, BackToSignIn } from "@/components/auth/auth-card";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { Button } from "@/components/ui/button";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Choose a new password" };
export const dynamic = "force-dynamic";

/**
 * `/auth/reset-password` (T050; FR-AUTH-05). Reached from the recovery email through
 * `/auth/callback`, which signs the user in. Without that session the link has expired.
 */
export default async function ResetPasswordPage() {
  const {
    data: { user },
  } = await createSupabaseServerClient().auth.getUser();

  if (!user) {
    return (
      <AuthCard
        title="This reset link has expired"
        description="Reset links work once and expire after an hour. Request a new one to continue."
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
