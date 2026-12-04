import type { Metadata } from "next";

import { AuthCard } from "@/components/auth/auth-card";
import { LoginForm } from "@/components/auth/login-form";

export const metadata: Metadata = { title: "Sign in" };

/** `/login` (T046). Signed-in visitors are sent to `/app` by the middleware. */
export default function LoginPage({
  searchParams,
}: {
  searchParams: { next?: string | string[] };
}) {
  const next = typeof searchParams.next === "string" ? searchParams.next : undefined;
  return (
    <AuthCard title="Sign in" description="Welcome back. Your notes are waiting.">
      <LoginForm next={next} />
    </AuthCard>
  );
}
