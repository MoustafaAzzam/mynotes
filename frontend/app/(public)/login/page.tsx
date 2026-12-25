import type { Metadata } from "next";

import { AuthCard } from "@/components/auth/auth-card";
import { LoginForm } from "@/components/auth/login-form";

export const metadata: Metadata = { title: "Sign in" };

/** `/login` (T046). Signed-in visitors are sent on by the middleware. */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[]; error?: string | string[] }>;
}) {
  const query = await searchParams;
  const next = typeof query.next === "string" ? query.next : undefined;
  const initialError =
    query.error === "google" || query.error === "account_deleted" ? query.error : undefined;
  return (
    <AuthCard title="Sign in" description="Welcome back. Your notes are waiting.">
      <LoginForm next={next} initialError={initialError} />
    </AuthCard>
  );
}
