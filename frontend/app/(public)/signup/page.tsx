import type { Metadata } from "next";

import { AuthCard } from "@/components/auth/auth-card";
import { SignupForm } from "@/components/auth/signup-form";

export const metadata: Metadata = { title: "Create account" };

/** `/signup` (T047). Signed-in visitors are sent to `/app` by the middleware. */
export default function SignupPage() {
  return (
    <AuthCard
      title="Create your account"
      description="Private notes, only for you. We'll email you a link to confirm your address."
    >
      <SignupForm />
    </AuthCard>
  );
}
