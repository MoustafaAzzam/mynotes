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

## Round 2 — re-review of the round 1 fixes: 2 important findings, 8 nits; all fixed

The account-switch guard had needed a fix in each round, so this round restructures it rather than patching it again (see the review-loop rule in review-phase2.md). The cover now always has two exits instead of depending on the reload completing.

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | important | If the account-switch reload were cancelled, the cover would stay forever. This becomes reachable once T064 adds its "leave page?" prompt. | The cover ("A different account signed in") now always offers **Reload now** (`reloadNow`) and **Sign out of the other account** (`cancelSwitch`). `cancelSwitch` ends the new account's session in this browser and returns to "session expired". The previous account can then sign in again and save its draft, with no reload. |
| 2 | important | The new reset-link failure copy dropped the "same browser" explanation, so a reset link opened on another device fails again with no reason given. | `resetLinkInvalid` now names all three causes and says to open the new link in this browser. |
| 3 | nit | A failed Google sign-in lost `next`. | `/login?error=google&next=<safe next>`. |
| 4 | nit | The switch reload kept the previous account's URL (note id, search term). | It now reloads to `/app`, or to the safe `next` when on `/login` or `/signup`. |
| 5 | nit | A double click on "Google (new tab)" started two flows, so the second PKCE verifier broke the first. | An `inFlight` guard covers the click until the tab has its URL. |
| 6 | nit | "I've signed in in another tab" gave no feedback, and a thrown error went unhandled. | `recheckSession` never rejects and resolves to a boolean. The dialog says "Still signed out…" when no session is found. |
| 7 | nit | A recheck could close the dialog for the token the API had just rejected, which would loop. | The token in use at the 401 is remembered, and a recheck clears the dialog only for a different token. |
| 8 | nit | The `currentPasswordRequired` copy said "below" when nothing was below it. | The copy is reworded. |
| 9 | nit | `MESSAGES.recoveryOnly` was unused. | Removed. |
| 10 | nit | A blocked pop-up showed a generic error. | A `popupBlocked` message now says to allow pop-ups. |

**Tests**:
- **Unit**: 112 in total (previously 108). Provider: two exits from a switch, a recheck ignores the rejected token, and reload to `/app`. Dialog: both exit buttons, "still signed out" feedback, one Google flow on a double click, and the blocked pop-up message.
- **E2E**: 54 passed.

**Note for T064**: the unsaved-changes guard may prompt on `beforeunload` during an account switch. After a "Stay" answer, the cover's Reload button tries again.

## Round 3 — re-review of the round 2 fixes: 4 important, 6 nits; resolved by simplifying

All four important findings came from two round 2 additions:
- **Keeping the page alive after an account switch** (`cancelSwitch`). This leaked the other account's cached data, raced the pending reload, and showed misleading copy.
- **The rejected-token comparison.** One path bypassed it, the captured token could be the wrong one, and it produced the wrong feedback.

Patching them would add more cases, so both were **removed**:

- **An account switch is one-way.** The page is covered for good, the query cache is cleared at once, and the cover offers a single **Reload**. Its copy says that unsaved changes on the page are lost. There is no path back to the old page, so the previous account's draft can never reach the new account, and a cancelled reload still has an exit. *Owner-visible tradeoff*: if another account signs in in this browser while a draft is unsaved, that draft is lost.
- **No rejected-token tracking.** Any session the auth server accepts closes the dialog. If the API and the auth server disagree about a token, which would be an ops misconfiguration (for example, JWKS), the dialog reopens on the next request. That is visible and harmless.

| # | Severity | Finding | Resolution |
|---|---|---|---|
| 1 | important | An auth event bypassed the rejected-token check | Check removed (see above). |
| 2 | important | Stale "Still signed out" feedback when the dialog reopened | The dialog body (`ExpiredContent`) renders only while open, so its state starts fresh each time. |
| 3 | important | "Sign out of the other account" raced the pending reload | Option removed. |
| 4 | important | `cancelSwitch` kept the other account's cached queries | Option removed; `track` also clears the query cache when a switch starts. |
| 5 | nit | `rejectedToken` was captured asynchronously and could be the wrong token | Removed. |
| 6 | nit | One feedback message for every recheck failure | `recheckSession` now returns `restored`, `signedOut` or `error`, and each failure has its own copy ("Still signed out…" or "Can't reach MyNotes…"). |
| 7 | nit | A second Google click cancels the tab that is already open | After the tab opens, a status line says "Google sign-in is open in another tab… Starting again cancels that tab." A reliable lock isn't possible: Google's pages sever the window handle, so `tab.closed` can't be trusted. |
| 8 | nit | The cover claimed a reload was in progress | The spinner is gone, and the copy says the page has to reload. |
| 9 | nit | `signOutOther` had no `catch` | Removed along with the option. |
| 10 | nit | "Session expired" copy appeared after a cancelled switch | Removed along with the option. |

**Tests**:
- **Unit**: 114 passed. New or changed: the switch clears the cache, Reload can be retried, and the old account can't uncover the page; recheck errors have their own message; no stale feedback when the dialog reopens; the cover has a single Reload; the open-Google-tab note.
- **E2E**: 54 passed.

## Round 4 — re-review of the round 3 simplification: no important findings; gate closed

The reviewer confirmed the one-way switch and the removal of rejected-token tracking hang together. It reported 1 pre-existing problem and 5 nits. All six were fixed without another round, under the rule that a round with no important findings closes the gate.

| # | Severity | Finding | Fix |
|---|---|---|---|
| 1 | pre-existing | If another account signs in in another tab through a server-side flow (Google, email link), this tab is never told, so its next save could use that account's token. | `SessionProvider` checks the cookie account on every `focus` and `visibilitychange`. A different account starts the switch cover. That check uses `getSession` locally, and only to cover the page, never to grant anything. |
| 2 | nit | Outages (5xx, 429, unparseable responses) were reported as "still signed out" | `isOutage` maps them to `error`, which shows "Can't reach MyNotes…". |
| 3 | nit | The "Google tab open" note went stale after a later failure | The note is cleared when the pop-up is blocked and when the call fails. |
| 4 | nit | During a switch, the old page stayed mounted, so a cleared query could refetch under the new account | The new `AccountSwitchGate` (in `app/providers.tsx`) replaces the whole page with the cover, so the old page's components unmount. |
| 5 | nit | Dialog feedback could survive a reopen that happened during the close animation | `ExpiredContent` is keyed by an opening counter. |
| 6 | nit | Status messages were inserted together with their live region, so screen readers might not announce them | The `role="status"` containers are always rendered, and only their text changes. |

**Tests**:
- **Unit**: 117 passed. New: the gate replaces the page and offers a single Reload; returning to the tab with a different cookie account starts the switch; recheck reports an outage for 503, 429, status 0 and an undefined status.
- **E2E**: 54 passed. lint, format, typecheck and build are clean.

## Outcome

The US1 review gate is **closed**: 4 rounds in total; the last had no important findings.

**Accepted tradeoffs for the owner**:
1. If a different account signs in in this browser while a draft is unsaved, the page reloads and the draft is lost. This keeps one account's data from ever reaching another.
2. If the API and the auth server disagree about a token (an ops misconfiguration), the session-expired dialog can reopen on each request instead of being suppressed.
3. A second "Google (new tab)" attempt cancels the first tab's sign-in. The UI says so.
