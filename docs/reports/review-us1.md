# T055 — US1 review (secure account access)

**Scope**: `61eba41..88955fd` (T042–T054), reviewed by a fresh-context `/code-review high`, checked against constitution Art. III.1, III.4 and IV; FR-AUTH-01..08; ui-states #8 and #17; research R13 and R21.

## Round 1 — 4 important findings, 4 nits; all fixed

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | important | The session-expired dialog had no way back in for Google-only accounts (Google was hidden and Escape was blocked). A sign-in finished in another tab was never noticed, because `/auth/callback` completes on the server and no event reaches this tab. | The dialog now offers **"Continue with Google (new tab)"**: `skipBrowserRedirect`, with the tab opened inside the click so popup blockers allow it. The new tab ends on the new `/auth/done` page. `SessionProvider.recheckSession()` re-reads the shared cookies when the tab regains focus, or on **"I've signed in in another tab"**, so a sign-in finished in any tab is picked up. |
| 2 | important | When account B signed in through the dialog, `onSuccess → clearSessionExpired` closed the overlay before the guard's reload committed. A's draft was then briefly visible and could be saved under B's token. | The provider now has a `switchingAccount` state and a `switching` ref. While switching, `clearSessionExpired` and every later auth event are ignored. The overlay stays up as "Switching account…" until the reload. |
| 3 | important | Every callback failure landed on the email-confirmation resend page, including expired reset links and cancelled Google sign-ins. | `callbackFailurePath()` picks the page by flow. Google (marked with `via=google`) goes to `/login?error=google`, which explains it. A reset link (`next=/auth/reset-password`) goes to `/auth/forgot-password?error=link_invalid`, with "request a new one" and the form. Sign-up confirmation still goes to `/auth/verify`. |
| 4 | important | `/auth/reset-password` accepted any signed-in session. `secure_password_change` was off, so someone at an unlocked browser could set a new password without knowing the old one. | **Server**: `require_current_password: true` in `config.jsonc`, with the matching dashboard setting documented in the README. Probed against the local auth server: a password session now gets `400 current_password_required`, and a recovery session still succeeds. **Page**: the form is offered only to a session whose token `amr` shows an email-link sign-in (`recovery`, `otp` or `magiclink`) less than an hour old (`lib/auth/recovery.ts`). Anyone else sees "This reset link has expired". |
| 5 | nit | Server-side `weak_password` and `email_address_invalid` errors appeared in the form alert, not on the field. | They now go on the field (`aria-invalid` + `aria-describedby`) and focus moves there. This applies to sign-up (password, email) and reset (weak or same password). |
| 6 | nit | Every 5xx showed "check your connection". | Status 0 now shows the connectivity message, and a 5xx shows "Something went wrong on our side". |
| 7 | nit | The Google button stayed disabled after pressing Back from Google's consent page (bfcache). | A `pageshow` event with `persisted` set re-enables it. |
| 8 | nit | The account-switch reload always went to `/app`, dropping the target page. | The reload now goes to the current page, or to the safe `next` from `/login` or `/signup`. The middleware now also sends a signed-in visitor on `/login?next=…` to the safe `next`. |

**Tests added or changed**:
- **Unit**: 108 in total (previously 80).
- **Callback**: Google failure, reset failure and `/auth/done` routing; `safeNext` covers `/auth/done` and refuses `/auth/verify`.
- **`recovery.test.ts`**: 12 cases.
- **Forms**: field-level server errors, 5xx vs. status 0, `current_password_required`, and the Google error on `/login`.
- **Dialog**: Google in a new tab; recheck on focus and on the button; "Switching account" state.
- **Provider**: the overlay stays up while switching; reload to the current page or the pending `next`; recheck picks up the same account; recheck with no session keeps the dialog up.
- **E2E**: 54 passed (9 tests × 6 projects). Two are new: a normal session can't use the reset page, and an expired reset link leads to requesting a new one. The Google start check now asserts `via=google`.

**Other checks**: `pnpm lint`, `format:check`, `typecheck` and `build` are clean. Backend: ruff, mypy and pytest are unchanged and passing.

## Round 2 — re-review of the fixes
See below.
