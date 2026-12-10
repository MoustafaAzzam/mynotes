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

## Round 2: 3 important, 5 nits; 7 fixed, 1 kept on purpose

Fresh-context `/code-review high 15751a6..HEAD` (86a89bf).

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | A settings validation error printed the ends of secret values (pydantic shortens only the middle of `input_value`) | `hide_input_in_errors=True` on both `JobSettings` and the web `Settings` | `test_a_validation_error_never_prints_secret_values`, `test_the_web_settings_hide_values_too` |
| 2 | important | Any bare 404 counted as "already gone", so a wrong base URL or proxy would mark jobs done while files stay | Only Storage's own answer counts (`NoSuchKey`, or `error: not_found` without a code); a bare 404 is `STORAGE_UNEXPECTED_404` and backs off and alerts like any failure | `test_a_404_that_isnt_storages_own_answer_is_an_error`; already-gone cases now carry the real bodies |
| 3 | important | The job engine sent `statement_timeout` as a startup parameter, which poolers may reject | Set per transaction (`set_config(…, true)` on `begin`), as the API engine does | `test_the_statement_timeout_is_set_per_transaction` |
| 4 | nit | "Missing after a retry" counted as deleted even when the earlier attempt never reached Storage (429, refused connection) | Only a sent request whose answer was lost (read timeout, dropped connection, 5xx) counts | `test_missing_after_a_retry_is_deleted_only_if_the_first_attempt_could_have_run` (6 cases) |
| 5 | nit | A step failing outright (database unreachable) logged without `alert=true` | `job_step_failed` carries `alert=True` | `test_a_failing_step_raises_an_alert` |
| 6 | nit | An odd 2xx from the signed-URL call (HTML, a JSON list) escaped as a raw Python error | Parsed defensively; `STORAGE_BAD_RESPONSE` | `test_an_odd_signed_url_answer_is_a_storage_error` |
| 7 | nit | After a delete, Back shows the list again (`[/app, /app]`) | **Kept on purpose**: the alternative (push) would put the deleted note back in Back history, which is worse. One extra Back on the same list is harmless. | — |
| 8 | nit | An idle-in-transaction or pooler idle limit could end the lock's connection mid-run, unnoticed | The lock connection runs `select 1` before each job: the idle timer resets, and if the connection was ended the run stops before taking another job | — (needs a server-side idle limit; covered by review) |

Every new test failed against the round-1 code. The web-settings test was first written with
a value pydantic cut in the middle, so it passed without the fix; it now puts a secret last.

Checkpoint re-run against the real local Storage: `python -m app.jobs.run` still recognizes the
real `NoSuchBucket` answer, and the per-transaction timeout works on a real connection.

**Results**: Backend 379 passed, 24 skipped; ruff, format and mypy clean. Frontend unchanged
since round 1 (220 unit, 126 E2E passing).

## Round 3: 1 important, 3 nits, all fixed

Fresh-context `/code-review high 15751a6..HEAD` (dce5d4b).

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | Every 403/404 on DELETE counted as "already deleted": a missing route, wrong API address, or the backend's 405→404 mapping would show "Note deleted." while the note stays | Only a 404 counts, and only after a GET confirms the note is gone (404 `NOT_FOUND`); otherwise the dialog shows the error | dialog tests "a 404 for a note that still exists is an error…", "a 403 never counts as deleted" |
| 2 | nit | A deletion whose completion failed to record was later audited as "already gone" | That failure is recorded as `DELETED_NOT_RECORDED`, and the retry audits it as deleted | `test_a_deletion_that_could_not_be_recorded_is_audited_as_deleted` |
| 3 | nit | The import-boundary test ignored relative imports (`from ...jobs import …`) | Relative imports are resolved against the file's package | `test_the_check_would_catch_a_relative_import` |
| 4 | nit | Removing the cached note while the note screen still watched it made it fetch the deleted note again | The entry is kept but marked old (`updatedAt: 0`), so it is never shown again and a later visit asks the server; any in-flight fetch is cancelled | dialog test "…retires the cached copy" |

Every new test failed against the round-2 code.

**Results**: Backend 381 passed, 24 skipped; ruff, format and mypy clean. Frontend 222 unit
tests; lint, typecheck and Prettier clean. E2E 126 passed.

## Round 4: 1 important, 3 nits; the "already gone" detail removed

Fresh-context `/code-review high 15751a6..HEAD` (6ad4f4b).

Rounds 1 to 4 each found a new edge case in one detail of my own: telling "this run deleted
the object" apart from "it was already missing" (`already_gone` in the audit metadata and run
counters). The spec asks only for a `storage.object_deleted` event (data-model
`audit_events.action`). The distinction can't be known reliably: an earlier attempt or run may
have deleted the object and lost its answer. So the design changed instead of being patched
again. `delete_object` now means "make sure it no longer exists", and the audit and counters
record only that the object is gone. This removes round-1 #6, round-2 #4 and round-3 #2 along
with this round's #1 and #2.

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | The "ours, not already gone" hint was lost when a later failure overwrote `DELETED_NOT_RECORDED`, or when a run ended in an error after an attempt that may have deleted | Removed with the `already_gone` detail (see above) | `test_missing_after_a_retry_is_done`; the audit test checks there is no `already_gone` |
| 2 | nit | `_may_have_run` counted write errors as "may have run" | Removed with the `already_gone` detail | — |
| 3 | nit | Back on the list, the deleted note showed until the list refetched | The note is removed from every cached list page at once, then the list refetches | dialog test "the deleted note leaves every cached list page at once" |
| 4 | nit | `create_signed_url` built `…//storage` when the Supabase URL has a path (httpx adds a slash) | Uses the base URL as given | `test_a_signed_url_keeps_a_base_path_intact` |

The new tests for #3 and #4 failed against the round-3 code.

**Results**: Backend 376 passed, 24 skipped (fewer tests: the ones for the removed detail
went with it); ruff, format and mypy clean. Frontend 223 unit tests; lint, typecheck and
Prettier clean. E2E 126 passed.

## Round 5: 1 important, 2 nits; 2 fixed, 1 kept on purpose

Fresh-context `/code-review high 15751a6..HEAD` (feefd55).

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | Pressing the browser's Back during a slow delete left the editor, but the delete's success still navigated to `/app` from wherever the user was, and could drop another note's unsaved typing without asking | Leaving the page is a per-call `mutate` callback, which TanStack skips after the dialog unmounts. The cache and list updates still run. | dialog test "if the page was left while the delete was on its way, it doesn't navigate" |
| 2 | nit | A setup-level problem (wrong key, missing bucket, wrong base URL) failed every job but alerted only after ~8.5 h of backoff | `STORAGE_AUTH`, `STORAGE_NO_BUCKET` and `STORAGE_UNEXPECTED_404` alert on the first failure, like `UNSAFE_PATH` | `test_a_setup_problem_alerts_on_the_first_failure` (3 codes) |
| 3 | nit | After deleting a note with unsaved edits, Forward returns to its address ("Note not found") | **Kept on purpose**, like round 2 #7: the address is left as forward history by the Back-button guard, and rewriting history further is riskier than a truthful "Note not found" | — |

Both new tests failed against the round-4 code.

**Results**: Backend 379 passed, 24 skipped; ruff, format and mypy clean. Frontend 224 unit
tests; lint, typecheck and Prettier clean. E2E 126 passed.

## Round 6: 3 important, 2 nits, all addressed

Fresh-context `/code-review high 15751a6..HEAD` (432f67b).

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | `cancelQueries` not awaited before marking the cached note old: a late revert could restore its fresh timestamp | Awaited. **Did not reproduce** on TanStack Query 5.108.4, which reverts at once (as round 5 noted); applied anyway because it costs nothing and protects against library changes | dialog test "a fetch of the note still on its way can't undo marking the copy as old" (passes before and after) |
| 2 | important | With a non-service key, Storage hides objects and answers `NoSuchKey`, so jobs would be marked done while files stay | `JobSettings` accepts only a service key (`sb_secret_…`, or a legacy JWT with role `service_role`); the job doesn't start otherwise | `tests/unit/test_job_key.py` |
| 3 | important | Storage reports a bad key as HTTP 400 with `statusCode: "403"` / `code: AccessDenied` in the body; it became `STORAGE_4XX`, so no immediate alert | `STORAGE_AUTH` also reads the body (checked against the real local Storage answer) | `test_other_client_errors_are_coded_and_not_retried` (real body added) |
| 4 | nit | The import-boundary test skipped `app/integrations` and dynamic imports by name | Checks all of `app` except `app/jobs`, and any string naming `app.jobs` | `test_every_web_side_package_is_checked`, `test_the_check_would_catch_a_dynamic_import` |
| 5 | nit | The web service would start with `SERVICE_DATABASE_URL` in its environment | `assert_safe_for_web` refuses it like the secret key | `test_the_web_service_refuses_the_owner_database_url` |

The tests for #2, #3 and #5 failed against the round-5 code. The tests for #4 check the checker,
so they don't depend on the app code.

**Results**: Backend 389 passed, 24 skipped; ruff, format and mypy clean. Frontend 225 unit
tests; lint, typecheck and Prettier clean. E2E 126 passed.

## Round 7: no important findings, 6 nits; the gate closes

Fresh-context `/code-review high 15751a6..HEAD` (dc74627). No blocking or important findings,
so the T106 gate closes. The three cheap nits were fixed; three are recorded as follow-ups.

| # | Severity | Finding | Outcome | Test |
|---|----------|---------|---------|------|
| 1 | nit | A setup-wide failure (bad key, bucket, address) failed and alerted on every job in the batch and pushed all their backoffs | **Fixed**: the run stops after the first such failure (one alert); the other jobs keep their attempts and backoff | `test_a_setup_problem_stops_the_run_after_one_job` |
| 2 | nit | Running the job locally needs the privileged values, but in `backend/.env` they stop the API from starting | **Fixed**: the job also reads `backend/.env.jobs` (git-ignored), the API reads only `.env`; `.env.example` explains it | `test_the_job_reads_env_jobs_and_the_web_service_does_not` |
| 3 | nit | A blank `SERVICE_DATABASE_URL=` or `SUPABASE_SECRET_KEY=` stopped the web service | **Fixed**: blank counts as unset | `test_a_blank_privileged_variable_counts_as_unset` |
| 4 | nit | An `UNSAFE_PATH` job stays pending forever (alerting every 6 h) | **Follow-up**: needs a terminal status (migration). Such a job can only come from a bug in a trigger; it is alerted, and an operator removes it by hand. Revisit with US5's triggers. | — |
| 5 | nit | Completed jobs are never deleted | **Follow-up**: add a retention step (e.g. delete completed rows after 30 days; each deletion is in `audit_events`) with US5's `purge_expired_staged`. | — |
| 6 | nit | A 429 ignores `Retry-After` | **Follow-up**: the job retries on its next run with backoff anyway; honour `Retry-After` when US5 adds user-facing Storage calls. | — |

The three new tests failed against the round-6 code.

**Results**: Backend 392 passed, 24 skipped; ruff, format and mypy clean. Frontend unchanged
since round 6 (225 unit, 126 E2E); the delete journey re-run passes in all 6 projects.
