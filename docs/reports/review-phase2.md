# Review — Phase 1–2 (T041)

**Reviewer**: separate fresh-context Claude Code pass (`/code-review high`), which read the
diff, constitution and specs but not the implementer's reasoning (constitution "AI-Assisted
Development and Review" items 2, 6, 7).
**Scope**: `f424586..468f3f2`, all of Phase 1 and Phase 2 (133 files).
**Classification**: the reviewer's "important" = **major**, "nit" = **minor**. No blocking findings.

| # | Severity | Finding | Resolution |
|---|---|---|---|
| 1 | major | A chunked or understated JSON body over the cap returned 500: FastAPI wraps non-HTTP exceptions raised during body parsing into a 400, and unlisted statuses fell back to 500 | `receive` now raises a `StarletteHTTPException(413)` subclass, which FastAPI passes through. Test: chunked 5 KB body on a 1 KB cap → 413 |
| 2 | major | Unlisted 4xx `HTTPException`s (400, 406, 408…) became 500 `INTERNAL_ERROR` | Unlisted 4xx → 422 `VALIDATION_ERROR` "The request is invalid."; unlisted 5xx → 500. Tests for 400/406/408/418/502 |
| 3 | major | `Content-Type: multipart/form-data` skipped the body cap on any route (memory DoS) | The cap applies to every request. Only the known upload routes (`POST /attachments`, `PUT /profile/avatar`) get the larger upload cap + 64 KiB framing. Tests |
| 4 | major | `user_tx` exit code (COMMIT, 503 mapping) ran **after** the response with FastAPI 0.165's default dependency scope, so a client could get 200 for a rolled-back write | **Confirmed with a reproduction** (default scope: error after `yield` → 200; `scope="function"` → 503). `UserTx` now uses `Depends(get_user_tx, scope="function")`. Test: a COMMIT failure gives 503 |
| 5 | major | The JWKS refetch limit was checked outside the lock and ignored failed fetches, so concurrent random `kid`s caused N sequential fetches | The interval is re-checked inside the lock and counts the last **attempt**, successful or not. Tests: 50 concurrent bogus kids → 1 refetch; repeated failures → 1 attempt per interval |
| 6 | major | After the TTL, one failed JWKS fetch made every request 503 although the cached keys were still valid | Stale-while-error: keep serving cached keys and log `jwks_serving_stale_keys`; raise only when no keys are cached. Tests |
| 7 | minor | Unhandled-exception 500s were produced outside CORS, so browsers saw a network error and lost the request id | New `UnhandledErrorMiddleware` is the innermost user middleware, so 500s get CORS and security headers. `RequestContextMiddleware` stays as the outer fallback. Test |
| 8 | minor | CI never ran the RLS spike or integration tests | The `db` job now installs uv, writes `backend/.env` from `supabase status` (`scripts/write-local-env.mjs`, which refuses non-local stacks) and runs `pytest tests/integration` |
| 9 | minor | A 2xx non-JSON body threw a raw `SyntaxError` in the frontend client | Wrapped in an `ApiError` of kind `service`. Test |
| 10 | minor | Clearing the deletion cache at 10k entries also dropped `mark_pending` entries | Eviction keeps pending entries. Test |

## Verification after fixes
- Backend: `ruff check`, `ruff format --check`, `mypy --strict app`; `pytest`: **83 passed**
  (68 unit, 15 integration including the RLS spike against the local pooler).
- Frontend: lint, typecheck, `vitest`: **26 passed**.
- Database: `supabase test db`: 17/17 (unchanged).

## Re-review 1 (fresh context, `468f3f2..8c79a8b`)

| # | Severity | Finding | Resolution |
|---|---|---|---|
| R1 | major | With an unknown `kid` during an auth outage, the swallowed refetch error made the API answer 401, which signs the user out, instead of 503 | `get_signing_key` returns None **only** when a successful fetch confirms the kid is unknown; otherwise it raises `JWKSUnavailable` (→ 503). Test at API level |
| R2 | major | The failed-fetch throttle only applied with a warm cache, so a cold start during an outage queued one 3-attempt fetch per request | Within the refetch interval after a failed attempt, `refresh` raises immediately when nothing usable is cached. Test: 20 concurrent cold requests → 1 fetch |
| R3 | major | Removing `shell` broke the Windows npm `supabase.cmd` shim | Both scripts use `execSync` with a fixed command string (shell lookup, no argument concatenation) |
| R4 | pre-existing | A `mark_pending` racing an in-flight lookup could be overwritten by a stale False | After the lookup, an existing pending mark wins. Test with an interleaved lookup |
| R5 | minor | Stale-while-error had no age bound, and `/ready` stayed green | `max_stale` (default 6 × TTL = 1 h); `is_warm` means usable within max_stale. Test |
| R6 | minor | `supabase:env` overwrote existing env files | Kept unless `--force` (CI passes `--force`) |
| R7 | minor | Missing `PUBLISHABLE_KEY` was written as the string `undefined` | Validated; exits 1 with a clear message |
| R8 | minor | The cache was unbounded once full of pending marks | When still full after eviction, answer without caching. Test |

Verification: backend `pytest` **88 passed** (73 unit, 15 integration), ruff, mypy clean.

## Re-review 2 (fresh context, `8c79a8b..013f2f2`)

| # | Severity | Finding | Resolution |
|---|---|---|---|
| S1 | major | A cancelled JWKS fetch (`/ready` timeout or client disconnect) was recorded as a failure, so a cold start returned 503 for 30 s | Throttle state is written only when a fetch actually finishes; a cancellation leaves it untouched. Test |
| S2 | pre-existing | A JWKS document with no usable keys replaced the cache (everyone got 401), and list-valued `alg`/`kty` raised TypeError (500) | An empty parse counts as a failed fetch and the old keys are kept; type guards on `kid`/`alg`/`kty`. Parametrized test |
| S3 | pre-existing | Requests with usable stale keys waited on the lock behind a slow retrying fetch (about 9 s) | `refresh` serves usable stale keys without waiting when a fetch is already running. Test |
| S4 | pre-existing | A lookup in flight across `set_lookup` cached a stale answer | A generation counter discards results from the replaced lookup and asks the new one. Test |
| S5 | minor | Pending results from lookups bypassed the size bound | Lookup results (True or False) are cached only within `MAX_ENTRIES`; `mark_pending` alone is always recorded (security mark, rate-limited 3/hour/user, documented). Test |
| S6 | minor | `max_stale < ttl` kept `/ready` red | Clamped to at least `ttl`. Test |
| S7 | minor | The env script showed a raw stack trace when the stack was down, and failed even when nothing would be written | try/catch with a clear message; exits early when both files exist and `--force` is absent. Checked by hand |
| S8 | minor | `force_refresh` was dead code | Removed |

Verification: backend `pytest` **96 passed**, ruff, mypy clean.

## Re-review 3 (fresh context, `013f2f2..7223f01`)

Three rounds of point fixes to the JWKS client and the deletion cache kept producing new
edge cases (lock and cancellation interplay), so both were **restructured** instead of patched again:

- **JWKS**: at most ONE fetch runs, as a background task. Callers wait through
  `asyncio.shield`, so cancelling a caller (client disconnect, `/ready` timeout) neither
  cancels nor discards the fetch. Every outcome, including unexpected exceptions, is recorded and
  throttled. The lock is gone.
- **Deletion cache**: explicit `mark_pending` marks live in their own set (never evicted, kept
  across `set_lookup`). Lookup answers (True or False) expire after the TTL in a bounded dict.

| # | Severity | Finding | Resolution |
|---|---|---|---|
| T1 | major | Non-`JWKSUnavailable` errors (e.g. `TypeError` from `PyJWK`) were neither recorded nor throttled → 500 on every request | `_fetch_and_store` records any `Exception` and re-raises it as `JWKSUnavailable` (→ 503). `_parse` also skips keys that raise `TypeError`/`ValueError`/`KeyError`. Tests |
| T2 | major | Cancelled callers bypassed the refetch throttle | Shared, shielded fetch task: cancelled waiters don't cancel or repeat it. Test: 20 cancelled waiters → 1 fetch, and its result is recorded |
| T3 | major | Permanent True lookup entries could fill the cache and disable it | Lookup answers expire after the TTL; only explicit marks are permanent (separate set). Tests |
| T4 | pre-existing | `/ready`'s timeout cancelled the fetch, so readiness could stay red forever | Fixed by T2: the fetch keeps running past the probe timeout, and the next probe sees the result |
| T5 | minor | A well-formed empty key set keeps revoked keys up to `max_stale` | **Accepted tradeoff**, documented in `_fetch_and_store`: an outage that serves an empty or broken set must not sign everyone out, and revocation still takes effect within `max_stale` (1 h) |
| T6 | pre-existing | `set_lookup` dropped explicit marks | Marks live in their own set, which `set_lookup` does not clear. Test |
| T7 | minor | A missing CLI was reported as "stack not running", and an invalid API_URL gave a stack trace | `supabase --version` check with its own message; URL parse wrapped in `fail()`. Checked by hand (missing CLI → clear message, exit 1) |
| T8 | minor | Paths were duplicated between the early-exit check and `write()` | `write()` takes `targets.backend` / `targets.frontend` |

Verification: backend `pytest` **100 passed** (85 unit, 15 integration), ruff, mypy clean; frontend 26 passed.

## Re-review 4 (fresh context, `7223f01..c869eab`): **no blocking or major findings**

Gate passed. The remaining minor and pre-existing findings were cheap and were fixed anyway (commit after `c869eab`):

| # | Severity | Finding | Resolution |
|---|---|---|---|
| U1 | minor | `aclose()` didn't await the cancelled fetch, and a cancellation could leave `_last_attempt_ok` True | Cancel and await it; `BaseException` marks the attempt as failed; owned client reset to None. Test |
| U2 | minor | Throttle was measured from the start of a slow failing fetch | `_attempted_at` is set at the END of each attempt |
| U3 | minor | The shared fetch logged under the starting request's id | Task created with a fresh `contextvars.Context()` |
| U4 | minor | A full cache of fresh entries was cleared entirely | Oldest half evicted (insertion order). Test |
| U5 | pre-existing | A deletion-lookup exception (DB timeout) became 500 | Mapped to `ServiceUnavailable` (503). Test |
| U6 | pre-existing | A kid published just after a fetch started was "confirmed unknown" → 401 for 30 s | `None` (401) only when the confirming fetch started after the request; otherwise 503 (retryable, no sign-out). `perf_counter` timestamps (monotonic is ~15 ms on Windows). Test |
| U7 | pre-existing | After `aclose()` the closed httpx client was reused | Covered by U1 |

## Outcome
- 4 review rounds; 0 blocking. All major findings fixed and re-reviewed; the last round had no major findings.
- Final verification: backend `pytest` **104 passed** (89 unit, 15 integration incl. the RLS spike), ruff and mypy strict clean; frontend lint, typecheck and format clean, `vitest` **26 passed**; `supabase test db` 17/17.
- Accepted tradeoff (T5): an empty or broken JWKS document keeps the previous keys for up to `max_stale` (1 h).
- **T041 complete.** Phase 2 checkpoint met; US1 may start.
