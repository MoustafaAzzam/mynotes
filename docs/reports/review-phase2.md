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

## Re-review
The fix commit was re-reviewed in a second fresh-context pass. The result is recorded below.
