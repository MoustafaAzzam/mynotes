# T122 — US5 review gate

Fresh-context `/code-review high` of the Phase 7 diff (efcad1a, base 56bc0c9). The first two
full-diff runs stalled (no findings; the machine had about 1.4 GB of RAM free), so round 1 ran as
two scoped reviews: `-- backend/ supabase/` and `-- frontend/`.

## Round 1: 8 important, 7 nits, all fixed

Every new test was checked to fail without its fix (fix set aside with `git stash`, or the old
Storage policy briefly re-created), then to pass with it.

### Backend and database

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | Text files starting with "BM" or "MZ" (e.g. a CSV `BMI,Weight,…`) were refused (415): `filetype` matches BMP/EXE on two ASCII letters | Text types are judged only as UTF-8 without NUL; `filetype.guess` is not consulted for them | `test_filetypes.py`: `health.csv`, `notes.md` cases |
| 2 | important | Animated PNGs (`image/apng` to `filetype`) were refused | `image/apng` counts as `image/png` | `test_filetypes.py`: real APNG |
| 3 | important | The owner's Storage delete policy let a user delete the checked file and upload unchecked bytes to the still-staged path | Migration `20261202000900` drops the policy; only the cleanup job (service key) deletes. Test cleanup now removes object rows as the owner | pgTAP `041` "not even the owner can delete"; `test_users_cannot_delete_their_stored_files_directly` |
| 4 | important | A stale save (older version still listing a removed file) got 404 "remove the file" instead of 409 | Save checks the version before tags and files | `test_a_stale_save_gets_the_conflict_not_a_file_error` |
| 5 | nit | A name with U+2028/9 passed the API but broke the database's locale-dependent `[:cntrl:]` rule (422) | The API also strips Zl/Zp; the database rule lists the same characters explicitly | `test_filetypes.py` line-separator case; pgTAP `040` |
| 6 | nit | Storage 429 became 503 | Mapped to 429 with `Retry-After` (upload and download URL) | `test_storage_rate_limiting_is_429_not_503` |
| 7 | nit | `ATTACH_MAX_BYTES` allowed up to 50 MiB; the bucket allows 10 MiB | Setting capped at 10 MiB | `test_attach_settings.py` |

### Frontend

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 8 | important | Undo after Remove, or pasting an image from another note, put a node in the body whose file wasn't on the note (unsavable, 422) | `AttachmentGuard` drops image/file nodes whose id is not in the draft's files | `attachment-guard.test.ts` (with a control showing Undo does restore a known file) |
| 9 | important | Download navigated the tab to Storage, so unsaved notes showed "Leave site?" | Download fetches the file and saves a local copy under its name; the page never navigates and the CSP is unchanged | "Download saves the file under its name without leaving the page" |
| 10 | important | Retry could take a note past 20 files | Retry checks the free places first | "Retry respects the 20-file limit…" |
| 11 | important | A Cancel that landed as the upload finished still added the file | After the upload, a cancelled (or closed) one is discarded instead | "an upload cancelled as it finishes is discarded, not added" |
| 12 | nit | Leaving during an upload cancelled it silently | Uploads under way count as unsaved for the guard | "leaving while a file uploads asks first" |
| 13 | nit | Remove during a Save could discard a file that Save was sending | No discard while saving (the staged file expires instead) | "Remove during a Save does not discard…" |
| 14 | nit | After "a file is no longer available", nothing showed which file | The API names the unusable ids (`details.missing_ids`, only ids the caller sent); those chips say "No longer available" | "marks exactly the files a Save reported as unavailable"; integration 404 test |
| 15 | nit | A deleted account was offered Retry | Own message, no Retry | "a deleted account gets no Retry" |

Round 1 had important findings, so the gate needs another round.

Also fixed while verifying round 1: two integration tests counted every row in the shared local
database, and E2E accounts' rows broke them. `test_attachments.py` counts only user A's rows;
`test_staged_expiry.py` purges already-expired uploads before each test and checks only A's
and B's paths.

Verification: backend 494 passed, 15 skipped (the 3 expiry tests re-run after the fix);
pgTAP 137 checks; frontend 247 unit tests; attachments E2E on all 6 projects.

## Round 2: 1 important, 11 nits, all fixed

Scoped the same way (`efcad1a..HEAD`). The backend and database side had no important
findings. Every new test below was checked to fail without its fix.

| # | Scope | Severity | Finding | Fix | Test |
|---|-------|----------|---------|-----|------|
| 16 | frontend | important | On a new note, a Save that finished while a file was still uploading released the Back guard; Back then left without asking | The new-note address step also waits while uploads run | "a new note keeps its Back guard while a file is still uploading after Save" |
| 17 | backend | nit | The early version check did not lock the note, so a save racing a newer one could still get the 404 | The check reads the version `for update` | `test_a_stale_save_racing_a_newer_one_still_gets_the_conflict` |
| 18 | backend | nit | Text uploads skipped the binary-format check entirely, so an all-ASCII PDF named `.txt` passed | `filetype.guess` is back for text, ignoring only the two-letter BMP/EXE signatures | `test_filetypes.py`: ASCII PDF as `report.txt` |
| 19 | database | nit | Migration 0900 would fail on a database already holding a name the new rule refuses | The migration cleans such names first | dry run in a rolled-back transaction |
| 20 | backend | nit | A rate limit given in the body of a sign response became 503 | Mapped to 429, as for upload | `test_signing_reads_a_rate_limit_from_the_body` |
| 21 | tests | nit | The expiry fixture deleted other accounts' cleanup jobs, leaving their files behind | Fixtures delete only A's and B's jobs | (fixture) |
| 22 | tests | nit | `_queued` counted every account's jobs | Scoped to A and B | (fixture) |
| 23 | frontend | nit | Nodes the guard dropped during Load latest stayed in the draft | After replacing content, fewer file nodes than given is reported as a change | (full suite) |
| 24 | frontend | nit | A Retry refused at the limit could never be retried | Retry stays offered | the Retry-limit test now removes a file and retries |
| 25 | frontend | nit | Storage 400/404 on download said "Try again" | "This file is no longer available." | "a file gone from Storage is reported as no longer available" |
| 26 | frontend | nit | A file removed during a Save that then failed stayed staged | Discarded once the Save is over, if still unwanted | "a file removed during a Save that fails is discarded afterwards" |
| 27 | frontend | nit | Without its details, a file downloaded as "File" (no extension) | `file.<ext>` from the stored type | "without its details, a file still downloads with an extension" |

Round 2 had an important finding, so round 3 reviews the round-2 fixes.

Verification: backend unit 277 and attachment/expiry/delete integration 33; pgTAP 137;
frontend 251 unit tests; attachments E2E on all 6 projects.

Full E2E after round 2: 130 passed; the 2 failures (US2 "save new note" on tablet-light and
desktop-light, both timeouts under load) passed when re-run alone.

## Round 3: 1 important, 4 nits, 1 pre-existing; 5 fixed, 1 left by choice

Reviewed `c995bef..ef1cc58` (the round-2 fixes) in one run.

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 28 | important | Round 2's text check refused ordinary text starting with other short ASCII signatures (`ID3` = MP3, `%!` = PostScript, ...) | Reversed: a text upload is refused only if it is really another accepted type (PDF, image, Office/ZIP) | `test_filetypes.py`: `ID3,...` CSV and `%!...` text accepted |
| 29 | nit | Download treated any Storage 400/404 as "no longer available" (an expired link or a proxy also gives those) | Only Storage's own `NoSuchKey` / `not_found` answer counts, as in the API's cleanup job | "an expired link is not mistaken for a missing file" |
| 30 | nit | Files refused at pick time for the 20-file limit could never be retried | Offered Retry (type and size refusals still are not) | "a file refused at the limit can be retried once there is room" |
| 31 | nit | The note lock was `for update`, which also blocks other transactions' foreign-key checks against the note | `for no key update`, the lock the save's UPDATE takes anyway | race test still passes |
| 32 | pre-existing | `test_cleanup_worker.py` still deleted every account's cleanup jobs | Scoped to users A and B | (fixture) |
| 33 | nit, left | A file removed during a Save is not discarded if the editor closes before the Save ends | Not changed: discarding then would race the Save still sending it and could fail it. The staged file expires within 24 h, as any abandoned upload does | — |

Round 3 had an important finding, so round 4 reviews the round-3 fixes.

Verification: backend unit 279, cleanup-worker and attachment integration 41; frontend 253.

## Round 4: 1 important, 4 nits, all handled

Reviewed `ef1cc58..5e9e096` (the round-3 fixes).

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 34 | important | With #32, the worker tests left E2E accounts' due jobs in place, so the worker under test processed them through a fake Storage (marked done, files kept) and the exact counts broke | Other accounts' pending jobs are moved 100 years later for the test and moved back after | 15 worker tests pass; a planted job for another account came through pending with its time unchanged |
| 35 | nit | The fixture still deleted every account's cleanup audit events | Scoped to A and B | (fixture) |
| 36 | nit | The browser's "missing object" check differed from the API's for `code: null` | Same rule (`code == null`) | (covered by the existing download tests) |
| 37 | nit | Text starting exactly like a GIF or PDF header is still refused | Kept on purpose (an all-ASCII PDF must stay refused); documented in code, pinned by a test | `test_filetypes.py`: `GIF89a vs GIF87a` as `notes.md` |
| 38 | nit | The round-3 heading miscounted severities | Corrected | — |

Round 4 had an important finding (in test code only), so round 5 reviews these fixes.

## Round 5: 3 important, 1 nit, 1 pre-existing; all fixed

Reviewed `5e9e096..81ee5b1` (the round-4 fixes). The three important findings were in the
cleanup-worker test fixture, not in the app.

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 39 | important | The drain test read every account's cleanup audit events and expected only A and B | Query scoped to A and B | worker tests |
| 40 | important | Round 4's "set other jobs aside" step could leave other accounts' jobs a century late if a run was killed | Removed: no longer needed (#41) | no pending job is more than 50 years ahead in the local database |
| 41 | important | A job queued for another account during a test run could still be finished by the fake Storage | `drain_cleanup_jobs` takes an optional `only_users` filter (tests only; production passes nothing and runs the unchanged query); the worker tests always pass A and B | `test_a_run_limited_to_some_users_leaves_other_jobs_alone`; a planted job for another account came through pending, 0 attempts, time unchanged |
| 42 | pre-existing | `filetype` calls anything starting "GIF" a GIF and "%PDF" a PDF, so "GIFs I like" in a `.md` was refused | For text, only the full header counts (`GIF87a`/`GIF89a`, `%PDF-`); an all-ASCII PDF stays refused | `test_filetypes.py`: "GIFs I like", "GIF,count", "%PDF notes" accepted |
| 43 | nit | The trade-off test showed only the narrowest case | Now shows both sides (full header refused, "GIF..." text accepted) | same |

Round 5 had important findings, so round 6 reviews these fixes.

Verification: backend unit 283; worker 16, attachments and expiry integration pass.

## Round 6: 1 important, 3 nits, 2 pre-existing; all fixed

Reviewed `81ee5b1..b491b41` (the round-5 fixes).

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 44 | important | `filetype` finds "%PDF" after a UTF-8 BOM, but the round-5 full-header check didn't skip the BOM, so a BOM-prefixed all-ASCII PDF named `.txt` passed as text | The header is looked for after an optional BOM | `test_filetypes.py`: BOM + ASCII PDF as `report.txt` refused |
| 45 | pre-existing | Files named `.gif`/`.pdf` were accepted on the library's short prefix alone ("GIF<html>..." stored as image/gif) | The full-header rule applies to every upload | `test_filetypes.py`: "GIFs I like" as `a.gif`, "%PDF notes" as `a.pdf` refused |
| 46 | nit | Tests ran only the filtered copy of the worker's query, never the production one | One query; the user filter is a nullable parameter. The unfiltered path was checked against the local database in a rolled-back transaction | worker tests run the same SQL |
| 47 | nit | A filtered run still reported the oldest pending job of every account | Same filter | worker tests |
| 48 | nit | No repair for jobs a killed round-4 run left a century late | The worker fixture moves back any pending job more than 50 years ahead (real backoff is at most 6 h) | (fixture) |
| 49 | pre-existing | The expiry tests purged other accounts' expired uploads and could miscount | `purge_expired_staged` takes the same test-only `only_users` filter; the tests use it and no longer purge others | 3 expiry tests |

Verification: backend unit 286; worker, expiry and attachment integration 45.

## Round 7: 0 important, 4 nits, 1 pre-existing; all fixed. Gate closed

Reviewed `b491b41..8b4ab73` (the round-6 fixes). No important findings, so the gate closes.

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 50 | nit | No test ran the production (unfiltered) job queries | Tests run them in transactions that are rolled back | `test_the_production_queries_run_unfiltered`, `test_the_production_purge_query_runs_unfiltered` |
| 51 | nit | The test-only filter was part of the production SQL | Production queries are back to their plain form; tests add `and user_id = any(:users)` to the same base text | worker and expiry tests |
| 52 | nit | The "one-time repair" ran before every worker test | Removed: no job is parked in the local database, and the parking code never left this branch | — |
| 53 | pre-existing | The expiry fixture deleted the test users' jobs twice, by path | Once, by `user_id` | (fixture) |
| 54 | nit | A BOM-prefixed PDF named `.pdf` was accepted with 3 junk bytes first | The BOM is skipped only for text; a PDF must start with `%PDF-` | `test_filetypes.py`: BOM + PDF as `report.pdf` refused |

Final verification: backend 510 passed, 15 skipped (the search p95 test failed once under
memory pressure and passed re-run alone); pgTAP 137; frontend 253 unit tests, lint, types,
format; full E2E after round 2 (130 + 2 re-run), attachments E2E after round 2.

**T122 closed.**
