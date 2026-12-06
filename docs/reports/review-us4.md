# T106 — US4 review gate

Fresh-context `/code-review high 15751a6..HEAD` of the Phase 6 diff (ee265f7).

## Round 1: 2 important, 8 nits, all fixed

The two worker findings came from one design choice: the whole batch ran in one transaction.
So the worker was restructured, not patched. The advisory lock is held in a transaction kept
open on its own connection (pooler-safe). Each job's outcome is committed on its own, right
after its Storage call, and any exception on a job is recorded against that job.

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | Deleting a note with unsaved edits opened "Discard unsaved changes?" instead of leaving | `guard.leave(href, { replace: true })` skips the guard; the editor uses it after a delete | editor test "with unsaved edits, deleting leaves…"; E2E now deletes with an unsaved edit |
| 2 | important | One non-Storage error rolled back the whole batch and kept the queue stuck on that job | Per-job transactions; any other exception is recorded as `UNEXPECTED` with backoff, and the run goes on | `test_an_unexpected_error_fails_only_that_job` |
| 3 | nit | After a successful delete, the dialog's Delete worked again until navigation | Buttons stay disabled once the delete has succeeded | dialog test "once deleted, the dialog's buttons stay disabled…" |
| 4 | nit | Ctrl+S still saved while the delete dialog was open | The shortcut is ignored while the dialog is open | editor test "Ctrl+S does not save while the delete dialog is open" |
| 5 | nit | Focus was lost (menu item unmounted) when the dialog closed; modal menu + modal dialog Radix issue | Menu is `modal={false}`; the dialog returns focus to "More actions" | editor test "closing the dialog returns focus…" |
| 6 | nit | A retried DELETE whose first attempt worked was audited as "already gone" | `delete_object` returns True for "missing" after a retry | `test_missing_after_a_retry_counts_as_deleted` |
| 7 | nit | A run that died lost the completions and audits of jobs it had already deleted | Same restructure as #2: each job commits on its own | `test_work_done_before_a_crash_is_kept` |
| 8 | nit | Backoff formula in data-model.md (2^n) disagreed with research.md and the code (1 min first) | Kept the behaviour (research R10: 1 min → 6 h); data-model.md and tasks.md now say `2^(n−1)` | existing backoff test |
| 9 | nit | `JobSettings` required the web-only `DATABASE_URL` and publishable key; batch size unbounded | Standalone settings with only the job's values; `cleanup_batch_size` is 1–1000 | `tests/unit/test_job_settings.py` |
| 10 | nit | `openapi.json` / `schema.d.ts` lacked `deleteNote` | `pnpm gen:api` | — |

The concurrency test now runs the second "cron run" on its own engine. Real overlapping runs are
separate processes, and with the lock on its own connection, one shared pool of 2 can't serve
two runs at once.

Every new test failed against the code before its fix (except the batch-size bounds, which the
old settings rejected for a different reason).

**Results**:
- Backend: 362 passed, 24 skipped (later stories); ruff, format and mypy clean.
- Database: 89 pgTAP checks pass.
- Frontend: 220 unit tests pass; lint, typecheck and Prettier clean.
- E2E: 126 passed in all 6 projects.
