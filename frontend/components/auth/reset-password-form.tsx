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
import { MESSAGES, MIN_PASSWORD_LENGTH, transientMessage } from "@/lib/auth/messages";
import { DEFAULT_NEXT } from "@/lib/auth/redirect";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

type FieldErrors = { password?: string; confirm?: string };
type FormError = { message: string; expired?: boolean } | null;

/**
 * Set a new password (T050; FR-AUTH-05). The recovery link has already been exchanged for a
 * session by `/auth/callback`, so this only calls `updateUser`.
 */
export function ResetPasswordForm() {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<FormError>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors: FieldErrors = {};
    if (password.length < MIN_PASSWORD_LENGTH) errors.password = MESSAGES.passwordTooShort;
    else if (confirm !== password) errors.confirm = MESSAGES.passwordsDontMatch;
    setFieldErrors(errors);
    setFormError(null);
    if (errors.password || errors.confirm) {
      focusFirstInvalid(formRef.current);
      return;
    }

    setPending(true);
    try {
      const { error } = await getSupabaseBrowserClient().auth.updateUser({ password });
      if (error) {
        setPending(false);
        if (error.code === "weak_password" || error.code === "same_password") {
          // Field problems go on the field (ui-states #8).
          const message =
            error.code === "same_password"
              ? MESSAGES.samePassword
              : error.message || MESSAGES.passwordTooShort;
          setFieldErrors({ password: message });
          focusFirstInvalid(formRef.current);
        } else {
          setFormError(messageFor(error));
        }
        return;
      }
      router.replace(DEFAULT_NEXT);
      router.refresh();
    } catch {
      setPending(false);
      setFormError({ message: MESSAGES.network });
    }
  }

  return (
    <form ref={formRef} noValidate onSubmit={(e) => void submit(e)} className="grid gap-4">
      {formError ? (
        <FormAlert>
          {formError.message}
          {formError.expired ? (
            <>
              {" "}
              <Link
                href="/auth/forgot-password"
                className="font-medium underline underline-offset-4"
              >
                Request a new link
              </Link>
            </>
          ) : null}
        </FormAlert>
      ) : null}
      <FormField
        label="New password"
        type="password"
        name="password"
        autoComplete="new-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        hint={`Use ${MIN_PASSWORD_LENGTH} or more characters.`}
        error={fieldErrors.password}
      />
      <FormField
        label="Confirm new password"
        type="password"
        name="confirm"
        autoComplete="new-password"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
        error={fieldErrors.confirm}
      />
      <SubmitButton pending={pending} pendingLabel="Updating…">
        Update password
      </SubmitButton>
    </form>
  );
}

function messageFor(error: {
  code?: string;
  message?: string;
  status?: number;
  name?: string;
}): FormError {
  const transient = transientMessage(error);
  if (transient) return { message: transient };
  if (error.code === "current_password_required" || error.code === "reauthentication_needed") {
    return { message: MESSAGES.currentPasswordRequired, expired: true };
  }
  if (error.name === "AuthSessionMissingError" || error.code === "session_not_found") {
    return { message: MESSAGES.resetSessionMissing, expired: true };
  }
  return { message: MESSAGES.updateFailed };
}
