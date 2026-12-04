"use client";

import { type FormEvent, useRef, useState } from "react";

import {
  focusFirstInvalid,
  FormAlert,
  FormField,
  FormStatus,
  SubmitButton,
} from "@/components/auth/form-parts";
import { EMAIL_RE, MESSAGES, transientMessage } from "@/lib/auth/messages";
import { callbackUrl, DEFAULT_NEXT } from "@/lib/auth/redirect";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/** Resend the sign-up confirmation email (T049; FR-AUTH-04). */
export function ResendConfirmationForm({ defaultEmail = "" }: { defaultEmail?: string }) {
  const formRef = useRef<HTMLFormElement>(null);
  const [email, setEmail] = useState(defaultEmail);
  const [emailError, setEmailError] = useState<string>();
  const [formError, setFormError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = email.trim();
    setFormError(null);
    setSentTo(null);
    if (!EMAIL_RE.test(trimmed)) {
      setEmailError(MESSAGES.invalidEmail);
      focusFirstInvalid(formRef.current);
      return;
    }
    setEmailError(undefined);

    setPending(true);
    try {
      const { error } = await getSupabaseBrowserClient().auth.resend({
        type: "signup",
        email: trimmed,
        options: { emailRedirectTo: callbackUrl(window.location.origin, DEFAULT_NEXT) },
      });
      const transient = error ? transientMessage(error) : null;
      // Same confirmation whether or not the address has a pending account.
      if (transient) setFormError(transient);
      else setSentTo(trimmed);
    } catch {
      setFormError(MESSAGES.network);
    } finally {
      setPending(false);
    }
  }

  return (
    <form ref={formRef} noValidate onSubmit={(e) => void submit(e)} className="grid gap-4">
      {formError ? <FormAlert>{formError}</FormAlert> : null}
      {sentTo ? (
        <FormStatus>If {sentTo} is waiting for confirmation, a new link is on its way.</FormStatus>
      ) : null}
      <FormField
        label="Email"
        type="email"
        name="email"
        autoComplete="email"
        inputMode="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={emailError}
      />
      <SubmitButton pending={pending} pendingLabel="Sending…">
        Resend confirmation email
      </SubmitButton>
    </form>
  );
}
