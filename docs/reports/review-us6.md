# T132 — US6 review gate

Fresh-context `/code-review high` of the Phase 8 diff (63cfc05, base 1b4684f), run as two scoped
reviews because of low memory: `-- backend/ supabase/` and `-- frontend/`. Checked against the
constitution (Art. IV.6, IV.12), FR-PROFILE-01..06 and research R11.

## Round 1: 5 important, 10 nits; 14 fixed, 1 no change

The migration `20261202001000` had not been pushed anywhere, so it was changed in place and the
local database reset.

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
