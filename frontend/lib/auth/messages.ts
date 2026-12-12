/**
 * Plain-language copy for Supabase Auth errors (T046–T050; FR-AUTH-01..05).
 *
 * Sign-in failures never say whether the account exists (spec US1 scenario 8): every
 * credential problem gets the same message. Only problems that are not about the account
 * (rate limits, connectivity) are named.
 */
export interface AuthErrorLike {
  code?: string;
  message?: string;
  status?: number;
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MIN_PASSWORD_LENGTH = 8;

export const MESSAGES = {
  invalidEmail: "Enter a valid email address.",
  passwordRequired: "Enter your password.",
  passwordTooShort: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
  passwordsDontMatch: "Passwords don't match.",
  badCredentials: "Incorrect email or password.",
  emailNotConfirmed: "Confirm your email before signing in. Check your inbox for the link.",
  rateLimited: "Too many attempts. Wait a few minutes and try again.",
  network: "Can't reach MyNotes. Check your connection and try again.",
  service: "Something went wrong on our side. Try again in a moment.",
  googleIncomplete: "Google sign-in didn't finish. Try again, or use your email and password.",
  accountDeleted: "This account has been deleted. Its notes and files are being removed.",
  resetLinkInvalid:
    "That reset link didn't work. Links work once, expire after an hour, and must be opened in the same browser that asked for them. Request a new one below, then open it in this browser.",
  currentPasswordRequired: "For your security, changing your password needs a fresh reset link.",
  googleTabOpen:
    "Google sign-in is open in another tab. Finish there, then come back. Starting again cancels that tab.",
  popupBlocked: "Your browser blocked the new tab. Allow pop-ups for MyNotes and try again.",
  stillSignedOut: "Still signed out. Finish signing in in the other tab first.",
  samePassword: "Choose a password different from your current one.",
  resetSessionMissing: "Your reset link has expired. Request a new one.",
  signupFailed: "Couldn't create your account. Try again.",
  signupDisabled: "New sign-ups are closed right now.",
  googleFailed: "Couldn't start Google sign-in. Try again.",
  sendFailed: "Couldn't send the email. Try again.",
  updateFailed: "Couldn't update your password. Try again.",
} as const;

const RATE_LIMIT_CODES = new Set([
  "over_request_rate_limit",
  "over_email_send_rate_limit",
  "over_sms_send_rate_limit",
]);

export function isRateLimited(error: AuthErrorLike): boolean {
  return error.status === 429 || RATE_LIMIT_CODES.has(error.code ?? "");
}

/**
 * Copy for problems that are not about the account itself, or null. A fetch that never got a
 * response (AuthRetryableFetchError, status 0) is a connectivity problem; any 5xx is a fault on
 * the server side, where "check your connection" would mislead.
 */
export function transientMessage(error: AuthErrorLike): string | null {
  if (isRateLimited(error)) return MESSAGES.rateLimited;
  if (error.status === 0) return MESSAGES.network;
  if (error.status !== undefined && error.status >= 500) return MESSAGES.service;
  return null;
}
