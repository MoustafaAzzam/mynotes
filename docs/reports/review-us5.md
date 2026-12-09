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
