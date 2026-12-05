# T095 — US3 review gate

Fresh-context `/code-review high 089a67f..HEAD` of the Phase 5 diff (c94551b).

## Round 1: 5 important, 4 nits, all fixed

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | A tag deleted while a draft uses it made Save show "note deleted elsewhere" | The 404 now carries `details.field = "tag_ids"`. The editor shows "A tag on this note was deleted. Remove it…", and the chip is marked deleted. | `test_foreign_or_unknown_tag_ids_are_404_and_change_nothing`; editor test "a tag deleted elsewhere is marked…" |
| 2 | important | A failed next page retried endlessly: each new observer fires at once | Auto-loading stops while `isFetchNextPageError`; only "Try again" retries. | organize test "a failed next page is not retried automatically" |
| 3 | important | A late `router.replace` reset the search box to older text | Pushed values are tracked until the URL shows them; a late one of ours is ignored. | organize test "a late URL update … doesn't overwrite newer typing" |
| 4 | important | Concurrent tag creates could pass the 500 cap | A per-user transaction advisory lock is taken before count and insert. | `test_concurrent_creates_never_pass_the_cap` (fails without the lock) |
| 5 | important | Body text in NFD wasn't found by an NFC query | `content_text` is NFC-normalized on save. | `test_body_text_in_decomposed_form_is_found` |
| 6 | nit | Rename read only `sqlstate` | Shared `core/db_errors.sqlstate_of` (also used in `deps`). | existing rename tests |
| 7 | nit | Picker "Create" compared names differently from the server; created unattached tags at 50 | It now compares like the server (NFC, whitespace collapsed, trimmed, lowercased); Create is hidden when the note is full. | editor test "the picker matches names like the server…" |
| 8 | nit | A cursor reused with another `q` or `tag_id` was accepted | The cursor carries a filter fingerprint; a mismatch is 422. | `test_a_cursor_only_works_for_the_filter_it_was_made_for` |
| 9 | nit | The banner showed "Tag: …" forever for a deleted tag | It shows "…" only while loading, otherwise "deleted tag". | organize test "a filter tag that no longer exists…" |

Every new frontend test failed against the code before its fix.

**Results**:
- Backend: 235 passing (tags, organize, search, unit); ruff and mypy clean.
- Frontend: 197 unit tests passing; lint and typecheck clean.
- E2E and the full backend suite still need to run again (the servers were stopped for low memory).

## Round 2

Pending: a re-review of the fixes for findings 1–5.
