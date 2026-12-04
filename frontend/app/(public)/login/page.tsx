import type { Metadata } from "next";

import { AuthCard } from "@/components/auth/auth-card";
import { LoginForm } from "@/components/auth/login-form";

export const metadata: Metadata = { title: "Sign in" };

/** `/login` (T046). Signed-in visitors are sent on by the middleware. */
export default function LoginPage({
  searchParams,
}: {
  searchParams: { next?: string | string[]; error?: string | string[] };
}) {
  const next = typeof searchParams.next === "string" ? searchParams.next : undefined;
  const initialError = searchParams.error === "google" ? "google" : undefined;
  return (
    <AuthCard title="Sign in" description="Welcome back. Your notes are waiting.">
      <LoginForm next={next} initialError={initialError} />
    </AuthCard>
  );
}
