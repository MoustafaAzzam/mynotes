import Link from "next/link";
import type { ReactNode } from "react";

/** Calm, centred frame shared by the public auth pages (T046–T050; research R21). */
export function AuthCard({
  title,
  description,
  children,
  footer,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-muted/40 px-4 py-10">
      <Link
        href="/"
        className="mb-6 text-lg font-semibold tracking-tight text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      >
        MyNotes
      </Link>
      <div className="w-full max-w-sm rounded-xl border bg-background p-6 shadow-sm sm:p-8">
        <div className="mb-6 grid gap-1.5">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {children}
      </div>
      {footer ? <div className="mt-6 text-sm text-muted-foreground">{footer}</div> : null}
    </main>
  );
}

export function BackToSignIn() {
  return (
    <Link href="/login" className="underline-offset-4 hover:text-foreground hover:underline">
      Back to sign in
    </Link>
  );
}
