# T132 — US6 review gate

Fresh-context `/code-review high` of the Phase 8 diff (63cfc05, base 1b4684f), run as two scoped
reviews because of low memory: `-- backend/ supabase/` and `-- frontend/`. Checked against the
constitution (Art. IV.6, IV.12), FR-PROFILE-01..06 and research R11.

## Round 1: 5 important, 10 nits; 14 fixed, 1 no change

The migration `20261202001000` had not been pushed anywhere, so it was changed in place and the
local database reset. (Round 2 moved that change into a new migration.)

### Backend and database

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | Anyone signed in could upload straight to `profile-avatars` with their own token (folder and layout checked only): no content check, no rate limit, no cleanup job, so files stayed forever | The insert policy also requires a pending, not-yet-due reservation for exactly that path (`app.avatar_upload_reserved`, security definer). Every stored avatar now becomes the avatar or is deleted by its reservation's job. Removes the T127 known limitation | pgTAP `050`: unreserved path denied, old queued avatar is not a reservation, reserved path allowed; `test_storage_refuses_an_avatar_upload_that_skipped_the_api` (real Storage) |
| 2 | nit | Unit apps now hit a real database lookup, so `test_commit_failure_returns_503_not_200` got 503 from the lookup, not from the commit | The shared unit helper `install_jwks` installs a no-database lookup for every unit app | existing unit tests (297) |
| 3 | nit | A setup failure (wrong key, missing bucket) failed and alerted every due request and lengthened all their backoffs | The run stops at the first setup failure; the others keep their attempts | `test_a_setup_failure_stops_the_run` |
| 4 | nit | List and bulk delete reported a bare 404 (wrong base URL) and Storage's 400-with-`statusCode: 429` as `STORAGE_4XX` | `STORAGE_UNEXPECTED_404` (setup failure, alerts at once) and `STORAGE_RATE_LIMITED` | `test_list_and_bulk_delete_failures_have_specific_codes`, `test_list_objects_walks_folders_and_pages` |
| 5 | nit | `ACCOUNT_FINAL_SWEEP_DELAY_MINUTES` accepted 0–60, shorter than a token's life | Minimum 61 | `test_a_final_sweep_shorter_than_the_token_lifetime_is_rejected` |
| 6 | nit | `email: ""` when the token has no email claim breaks `format: email` | **No change**: anonymous and phone sign-in are disabled (`config.jsonc`), so every token (email/password, Google) carries an email; changing the contract would need owner approval | — |
| 7 | nit | A missing avatar object raised an alert, but a replace racing a read causes that normally | Warning without `alert` | — |

### Frontend

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 8 | important | With unsaved note changes, the browser's "Leave site?" prompt could keep the user on a dead page after ACCOUNT_DELETED, and the gate never tried again | One shared `leaveDeletedAccount` marks the page as leaving; the unsaved-changes guard then never asks (`forced-leave`) | "the unsaved-changes guard no longer asks once the page is leaving" |
| 9 | important | If sign-out failed, `/login` (session still there) bounced back to `/app` forever | On a failed sign-out the `sb-…` session cookies are removed directly before leaving | "removes the session cookies itself when signing out fails" |
| 10 | important | Sign-out failing inside the mutation's `onSuccess` showed "Couldn't delete the account" for a deletion that happened | The dialog leaves through the shared path, which never throws; the dialog stays locked | "a failed sign-out after the deletion still leaves and never says it failed" |
| 11 | important | Name length counted in UTF-16 units without NFC, so names the API accepts (emoji, decomposed accents) were blocked | Counted as code points after NFC | "counts characters as the API does" |
| 12 | nit | Dialog and gate both signed out and navigated on ACCOUNT_DELETED | The shared path runs once for both callers | "runs once when the gate and the dialog both ask"; dialog "leaves once" |
| 13 | nit | A broken avatar URL announced "No avatar" next to Replace/Remove; the cached profile outlived its 60 s URL | Label "Avatar couldn't be loaded"; profile cache time 50 s | "says so when the avatar can't be loaded" |
| 14 | nit | Every 415 showed the type message, hiding the API's own reason | The API's message is shown when it gives one | "shows the server's own reason when it gives one" |
| 15 | nit | A throwing `onAccountDeleted` listener would replace the ApiError | Listeners are called inside try/catch | — |

New tests were not each re-run against the code without their fix (unlike the US5 review), so
the claim is only that they pass with the fixes.

**Verification**: pgTAP 7 files PASS; backend unit 297 passed; `test_profile.py` +
`test_account_deletion.py` 52 passed; Vitest 19 files, 284 passed; typecheck, lint, Prettier
clean; Playwright profile, notes-save and delete specs in desktop-light and mobile-dark: 20
passed.

## Round 2 (backend and database): 2 important, 4 nits; all fixed

Review of the round 1 fixes (`63cfc05..c1e007e -- backend/ supabase/`). The first attempt over
the whole diff stalled (low memory), so it ran in two parts.

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 16 | important | A reservation still counted after its path became the avatar (until due, ~1 h). After that avatar was replaced and its object deleted, a direct upload to the same path passed the policy again | Reservations are single-use: when a path becomes the avatar, the trigger makes its reservation due at once, which ends it. The worker then completes it without deleting the current avatar | pgTAP: "once the reserved path is the avatar, its reservation is used up", "a used reservation never allows another upload to its path"; `test_put_avatar_stores_it…` and `test_replacing_the_avatar…` updated |
| 17 | important | An old avatar's deletion job in backoff (future `next_attempt_at`, reason `avatar_replaced`) counted as a reservation | Reservations get their own reason, `avatar_reserved` (data-model updated), and count only while untried (`attempt_count = 0`) | pgTAP: "a reservation has its own reason", "an old avatar queued for deletion is not a reservation, even in backoff" |
| 18 | nit | The policy change edited an already-committed migration, so a database migrated at 63cfc05 would keep the old policy | `20261202001000` restored to its 63cfc05 content; the reason, functions and policy live in the new `20261202001100_avatar_reservations.sql` | pgTAP suite after `db reset` |
| 19 | nit | Round 1 dropped the alert for a missing current avatar entirely | On `STORAGE_NOT_FOUND` the path is re-read; it alerts if the profile still points at it | `test_a_missing_current_avatar_raises_an_alert` |
| 20 | nit | The 61-minute minimum left 1 min of margin, against the 5 min the code says it needs | Minimum 65; the setting and `.env.example` say it follows `jwt_expiry` | `…shorter_than_the_token_lifetime…[64]` |
| 21 | nit | One storage setup failure also paused auth-only steps (and the reverse) | After a setup failure only steps needing that service wait (no attempt spent); the run stops when both are broken | `test_a_storage_setup_failure_still_lets_auth_steps_run`; `test_a_setup_failure_stops_the_run` still passes |

Each new test was run before its fix: the 4 new pgTAP checks failed against the round 1
database, and the 3 new backend tests failed against the round 1 code.

**Verification**: pgTAP 7 files PASS (050: 46 checks); backend unit 298 passed; `test_profile.py`,
`test_account_deletion.py`, `test_cleanup_worker.py` 72 passed; ruff and mypy clean.

## Round 2 (frontend): 1 important, 2 nits, 2 pre-existing; all fixed

Review of the round 1 frontend fixes (`63cfc05..c1e007e -- frontend/`). The reviewer also
checked that a failed sign-out leaves no session behind: `@supabase/auth-js` 2.120.0 removes the
local session before calling the server, so the cookie fallback from finding 9 is a backstop only.

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 22 | important | Round 1's "show the API's message" caught every 413/415/422, so users saw generic text ("The request is too large.") instead of image wording | Back to image wording: 413 → size message; 415 → "Choose a JPEG, PNG or WebP image whose contents match its file type." (the precheck already handles extension, size and empty files) | "uses image wording for refusals, not the API's generic text" |
| 23 | nit | `gcTime: 50_000` counts from leaving the page, not from the fetch, so an expired URL could still render | A cached profile whose URL is over 50 s old shows the loading state until the refetch returns; `gcTime` removed | "never shows a cached avatar URL that may have expired" |
| 24 | nit | The length check trimmed with JS `trim()` before NFC; Python strips a different whitespace set after NFC | NFC first, then `stripLikePython` (Python's `isspace` set) | "trims as the API does" |
| 25 | pre-existing | Leaving waited on `signOut()` without a limit; a stalled request kept the user on a dead page | Sign-out waits at most 3 s, then the cookies are cleared and the page leaves | "leaves anyway when signing out hangs" |
| 26 | pre-existing | A "session expired" dialog could flash while queries failed between sign-out and the redirect | `onSessionExpired` is ignored once the page is leaving | session-context: "shows no 'session expired' while leaving a deleted account" |

Each new test failed against the round 1 code before its fix.

**Verification**: Vitest 19 files, 288 passed; typecheck, lint, Prettier clean; Playwright
profile spec in desktop-light and mobile-dark: 4 passed.

## Round 3: 1 important, 3 nits, 1 pre-existing; 4 fixed, 1 no change

Review of the round 2 fixes (`c1e007e..c0498c8`, whole diff). The reviewer found no bugs in the
reservation migration and trigger, the per-service pause, the 65-minute minimum, the Python-style
trim or the sign-out timeout.

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 27 | important | The stale-URL guard hid the whole page during any refetch once the data was over 50 s old, unmounting the name form (typed text lost), the uploader (mid-upload) and the delete dialog | Only before this mount's first fetch (`!isFetchedAfterMount`), when nothing on the page holds input yet; later refetches never unmount anything | "a later refetch never replaces the page, so typed input survives" (failed before the fix) |
| 28 | nit | The error box keyed on the masked `profile`, so it could flash during a refetch after an earlier failure | The error box checks `query.data` | — |
| 29 | nit | The alert check re-read the path with `ensure_and_get`, which inserts | Read-only `repo.avatar_path` | `test_a_missing_current_avatar_raises_an_alert` |
| 30 | nit | Requests paused by a broken service left no trace in the run's numbers | `AdvanceResult.skipped`, logged in `account_deletion_run` | `test_a_setup_failure_stops_the_run` (`skipped == 1`) |
| 31 | pre-existing | A profile pointing at a deleted object alerts on every load and never repairs itself | **No change**: that state means a bug or an out-of-band delete, which should be looked into, not silently cleared. Collapsing repeated alerts is the log pipeline's job | — |

If the page opens on a stale cached profile and the refetch fails, the old URL still renders and
the image shows "Avatar couldn't be loaded". That case is accepted: the label is accurate and the
rest of the page works.

**Verification**: backend unit 298 passed; `test_profile.py` + `test_account_deletion.py` 54
passed; ruff and mypy clean; Vitest 19 files, 289 passed; typecheck and lint clean.

## Round 4: 0 important, 1 nit, 2 pre-existing; all fixed. Gate closed

Review of the round 3 fixes (`c0498c8..0587812`). No important findings, so the T132 gate closes.
The three findings were fixed anyway:

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 32 | nit | When both services broke, the requests left in the batch were in neither `processed` nor `skipped` | They are added to `skipped` before the run stops | `test_requests_left_when_both_services_break_count_as_skipped` (failed before the fix) |
| 33 | pre-existing | A failed refresh after opening the page left the old profile with no error and no retry | Inline "Couldn't refresh your profile" alert with Try again; the profile stays usable | "keeps the saved profile and offers a retry when a refresh fails" (failed before the fix) |
| 34 | pre-existing | "Try again" after a failed first load supposedly kept the error up with no feedback | Error box hidden while fetching. The test passed before the change too: TanStack Query v5 already resets a failed first load to `pending` on retry. Kept as a regression test | "shows loading, not the same error, while Try again runs" |

**Verification**: `test_account_deletion.py` 21 passed; ruff and mypy clean; Vitest 19 files,
291 passed; typecheck and lint clean.

## Outcome

Four rounds, 34 findings: 8 important, all fixed; 2 left unchanged with reasons (#6, #31).
