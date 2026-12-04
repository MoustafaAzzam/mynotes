"use client";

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
import { Divider } from "@/components/auth/login-form";
import { EMAIL_RE, MESSAGES, MIN_PASSWORD_LENGTH, transientMessage } from "@/lib/auth/messages";
import { callbackUrl, DEFAULT_NEXT } from "@/lib/auth/redirect";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type FieldErrors = { email?: string; password?: string };

/** Email/password registration (T047; FR-AUTH-01, FR-AUTH-03, FR-AUTH-04). */
export function SignupForm() {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = email.trim();
    const errors: FieldErrors = {};
    if (!EMAIL_RE.test(trimmed)) errors.email = MESSAGES.invalidEmail;
    if (password.length < MIN_PASSWORD_LENGTH) errors.password = MESSAGES.passwordTooShort;
    setFieldErrors(errors);
    setFormError(null);
    if (errors.email || errors.password) {
      focusFirstInvalid(formRef.current);
      return;
    }

    setPending(true);
    try {
      const { error } = await getSupabaseBrowserClient().auth.signUp({
        email: trimmed,
        password,
        options: { emailRedirectTo: callbackUrl(window.location.origin, DEFAULT_NEXT) },
      });
      // An already-registered address is treated like a new one, so the form never reveals
      // which emails have accounts (Supabase also hides this while confirmations are on).
      if (error && error.code !== "user_already_exists" && error.code !== "email_exists") {
        setPending(false);
        const outcome = outcomeFor(error);
        if ("field" in outcome) {
          // Server-side field problems are shown on the field, like client ones (ui-states #8).
          setFieldErrors({ [outcome.field]: outcome.message });
          focusFirstInvalid(formRef.current);
        } else {
          setFormError(outcome.form);
        }
        return;
      }
      router.push(`/auth/verify?${new URLSearchParams({ email: trimmed })}`);
    } catch {
      setPending(false);
      setFormError(MESSAGES.network);
    }
  }

  return (
    <div className="grid gap-4">
      <form ref={formRef} noValidate onSubmit={(e) => void submit(e)} className="grid gap-4">
        {formError ? <FormAlert>{formError}</FormAlert> : null}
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
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          hint={`Use ${MIN_PASSWORD_LENGTH} or more characters.`}
          error={fieldErrors.password}
        />
        <SubmitButton pending={pending} pendingLabel="Creating account…">
          Create account
        </SubmitButton>
      </form>
      <Divider />
      <GoogleButton next={DEFAULT_NEXT} onError={setFormError} />
      <p className="text-center text-sm text-muted-foreground">
        Already have an account?{" "}
        <Link
          href="/login"
          className="font-medium text-foreground underline-offset-4 hover:underline"
        >
          Sign in
        </Link>
      </p>
    </div>
  );
}

type Outcome = { field: "email" | "password"; message: string } | { form: string };

function outcomeFor(error: { code?: string; message?: string; status?: number }): Outcome {
  const transient = transientMessage(error);
  if (transient) return { form: transient };
  switch (error.code) {
    case "weak_password":
      // Supabase names the rule that failed (length, character classes, leaked password).
      return { field: "password", message: error.message || MESSAGES.passwordTooShort };
    case "email_address_invalid":
      return { field: "email", message: MESSAGES.invalidEmail };
    case "signup_disabled":
    case "email_provider_disabled":
      return { form: MESSAGES.signupDisabled };
    default:
      return { form: MESSAGES.signupFailed };
  }
}
