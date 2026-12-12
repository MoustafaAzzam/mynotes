"use client";

import type { User } from "@supabase/supabase-js";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState } from "react";

import {
  focusFirstInvalid,
  FormAlert,
  FormField,
  SubmitButton,
} from "@/components/auth/form-parts";
import { GoogleButton } from "@/components/auth/google-button";
import { EMAIL_RE, MESSAGES, transientMessage } from "@/lib/auth/messages";
import { safeNext } from "@/lib/auth/redirect";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

interface LoginFormProps {
  /** Where to go after signing in; only safe same-origin paths are honoured. */
  next?: string;
  /**
   * Embedded use (session-expired dialog, ui-states #17): called instead of navigating, so the
   * page underneath stays mounted. Google opens in a new tab there, and the sign-up link is
   * hidden, because it would leave the page.
   */
  onSuccess?: (user: User | null) => void;
  defaultEmail?: string;
  /** `google`: a Google sign-in came back from `/auth/callback` without a session.
   * `account_deleted`: the API refused the account because its deletion was requested (US6). */
  initialError?: "google" | "account_deleted";
}

type FieldErrors = { email?: string; password?: string };
type FormError = { message: string; unconfirmedEmail?: string } | null;

/** Email/password sign-in (T046; FR-AUTH-02, FR-AUTH-03; spec US1 scenario 8). */
export function LoginForm({ next, onSuccess, defaultEmail = "", initialError }: LoginFormProps) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [email, setEmail] = useState(defaultEmail);
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<FormError>(
    initialError === "google"
      ? { message: MESSAGES.googleIncomplete }
      : initialError === "account_deleted"
        ? { message: MESSAGES.accountDeleted }
        : null,
  );
  const [pending, setPending] = useState(false);
  const embedded = onSuccess !== undefined;
  const target = safeNext(next);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = email.trim();
    const errors: FieldErrors = {};
    if (!EMAIL_RE.test(trimmed)) errors.email = MESSAGES.invalidEmail;
    if (!password) errors.password = MESSAGES.passwordRequired;
    setFieldErrors(errors);
    setFormError(null);
    if (errors.email || errors.password) {
      focusFirstInvalid(formRef.current);
      return;
    }

    setPending(true);
    try {
      const { data, error } = await getSupabaseBrowserClient().auth.signInWithPassword({
        email: trimmed,
        password,
      });
      if (error) {
        setPending(false);
        setPassword("");
        if (error.code === "email_not_confirmed") {
          setFormError({ message: MESSAGES.emailNotConfirmed, unconfirmedEmail: trimmed });
        } else {
          // One message for every credential problem: never reveal whether the account exists.
          setFormError({ message: transientMessage(error) ?? MESSAGES.badCredentials });
        }
        return;
      }
      if (onSuccess) {
        setPending(false);
        setPassword("");
        onSuccess(data.user);
      } else {
        router.replace(target);
        router.refresh();
      }
    } catch {
      setPending(false);
      setFormError({ message: MESSAGES.network });
    }
  }

  return (
    <div className="grid gap-4">
      <form ref={formRef} noValidate onSubmit={(e) => void submit(e)} className="grid gap-4">
        {formError ? (
          <FormAlert>
            {formError.message}
            {formError.unconfirmedEmail ? (
              <>
                {" "}
                <Link
                  className="font-medium underline underline-offset-4"
                  href={`/auth/verify?${new URLSearchParams({ email: formError.unconfirmedEmail })}`}
                >
                  Resend confirmation email
                </Link>
              </>
            ) : null}
          </FormAlert>
        ) : null}
        <FormField
          label="Email"
          type="email"
          name="email"
          autoComplete="email"
          inputMode="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={fieldErrors.email}
        />
        <FormField
          label="Password"
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          error={fieldErrors.password}
          autoFocus={embedded && defaultEmail !== ""}
        />
        <div className="-mt-2 text-right text-sm">
          <Link
            href="/auth/forgot-password"
            className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            target={embedded ? "_blank" : undefined}
            rel={embedded ? "noopener" : undefined}
          >
            Forgot password?
          </Link>
        </div>
        <SubmitButton pending={pending} pendingLabel="Signing in…">
          Sign in
        </SubmitButton>
      </form>

      <Divider />
      {embedded ? (
        <GoogleButton
          next="/auth/done"
          newTab
          onError={(m) => setFormError(m ? { message: m } : null)}
        />
      ) : (
        <>
          <GoogleButton next={target} onError={(m) => setFormError(m ? { message: m } : null)} />
          <p className="text-center text-sm text-muted-foreground">
            New to MyNotes?{" "}
            <Link
              href="/signup"
              className="font-medium text-foreground underline-offset-4 hover:underline"
            >
              Create an account
            </Link>
          </p>
        </>
      )}
    </div>
  );
}

export function Divider() {
  return (
    <div className="flex items-center gap-3 text-xs uppercase text-muted-foreground">
      <span className="h-px flex-1 bg-border" />
      or
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}
