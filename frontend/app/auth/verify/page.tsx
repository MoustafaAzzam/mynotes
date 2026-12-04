import type { Metadata } from "next";

import { AuthCard, BackToSignIn } from "@/components/auth/auth-card";
import { ResendConfirmationForm } from "@/components/auth/resend-confirmation-form";

export const metadata: Metadata = { title: "Confirm your email" };

/**
 * `/auth/verify` (T049): "check your email" after sign-up, or the explanation for a link that
 * `/auth/callback` could not use, with a way to get a new one.
 */
export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string | string[]; error?: string | string[] }>;
}) {
  const query = await searchParams;
  const email = typeof query.email === "string" ? query.email : "";
  const failed = query.error !== undefined;

  if (failed) {
    return (
      <AuthCard
        title="This link is invalid or has expired"
        description={
          <>
            Email links work once, expire after an hour, and must be opened in the same browser you
            used to sign up or request them. If you already confirmed your email, just sign in.
            Otherwise, request a new link below.
          </>
        }
        footer={<BackToSignIn />}
      >
        <ResendConfirmationForm defaultEmail={email} />
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Check your email"
      description={
        email ? (
          <>
            We sent a confirmation link to <strong className="text-foreground">{email}</strong>.
            Open it in this browser to finish creating your account.
          </>
        ) : (
          <>We sent you a confirmation link. Open it in this browser to finish signing up.</>
        )
      }
      footer={<BackToSignIn />}
    >
      <p className="mb-4 text-sm text-muted-foreground">
        Didn&apos;t get it? Check your spam folder, or send it again.
      </p>
      <ResendConfirmationForm defaultEmail={email} />
    </AuthCard>
  );
}
