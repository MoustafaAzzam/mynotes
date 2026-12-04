import type { Metadata } from "next";

import { AuthCard, BackToSignIn } from "@/components/auth/auth-card";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";

export const metadata: Metadata = { title: "Reset your password" };

/** `/auth/forgot-password` (T050; FR-AUTH-05). */
export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { error } = await searchParams;
  return (
    <AuthCard
      title="Reset your password"
      description="Enter the email you signed up with and we'll send you a link to choose a new password."
      footer={<BackToSignIn />}
    >
      <ForgotPasswordForm linkInvalid={error !== undefined} />
    </AuthCard>
  );
}
