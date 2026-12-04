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
import { callbackUrl } from "@/lib/auth/redirect";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

/** Request a password-reset email (T050; FR-AUTH-05). */
export function ForgotPasswordForm({ linkInvalid = false }: { linkInvalid?: boolean }) {
  const formRef = useRef<HTMLFormElement>(null);
  const [email, setEmail] = useState("");
  const [emailError, setEmailError] = useState<string>();
  const [formError, setFormError] = useState<string | null>(
    linkInvalid ? MESSAGES.resetLinkInvalid : null,
  );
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
      const { error } = await getSupabaseBrowserClient().auth.resetPasswordForEmail(trimmed, {
        redirectTo: callbackUrl(window.location.origin, "/auth/reset-password"),
      });
      const transient = error ? transientMessage(error) : null;
      // Anything that is not a rate limit or outage gets the same confirmation, so the page
      // never reveals whether an account exists for the address.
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
        <FormStatus>
          If an account exists for {sentTo}, we&apos;ve sent a link to reset its password. The link
          works once and expires in one hour. Open it in this browser.
        </FormStatus>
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
        Send reset link
      </SubmitButton>
    </form>
  );
}
