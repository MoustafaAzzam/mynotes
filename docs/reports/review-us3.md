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

## Round 2: 4 important, 1 pre-existing, 5 nits

The search-box findings were new edge cases of the round-1 patch, so the design changed instead
of being patched again. `/app` renders nothing from its query on the server, so the list
controls now replace the URL in place (`window.history.replaceState`, which Next.js syncs with
`useSearchParams`). The URL never lags, and there are no in-flight pushes to track.

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | A tag deleted between the ownership check and the `note_tags` insert still gave a bare 404 | `owned_ids` locks the checked tags `for key share` until the save commits, so a concurrent delete waits | organize/tags suites (the lock runs under `mynotes_api`) |
| 2 | important | After the missing-tag 404 the picker didn't know which tag was gone | The tag list is invalidated on that error | editor test "a tag deleted elsewhere is marked…" |
| 3 | important | Whitespace-only typing could be wiped | History API redesign: the URL-visible `q` is computed from the href | organize test "a sort change mid-search…" |
| 4 | important | Pushes that never landed stayed tracked and swallowed later Back/Forward | History API redesign: nothing is tracked | organize test "Back/Forward or a link…" |
| 5 | pre-existing | Sort, order or Clear filter during a pending search dropped it | Every control writes the box's current text | organize test "a sort change mid-search…" |
| 6 | nit | A tag just created in the picker showed as deleted until the refetch | Added to the tag cache before joining the draft | — |
| 7 | nit | The banner showed "Tag: …" forever when tags failed to load | Shows "name unavailable" | — |
| 8 | nit | Notes saved before the fix keep NFD `content_text` | Not applicable: nothing is deployed and there is no stored user data. A backfill would also bump `updated_at` through the touch trigger. Recorded here for the first deploy. | — |
| 9 | nit | The cursor payload changed without a version bump; "Try again" resent a rejected cursor | `_VERSION = 2`; "Try again" after a 422 resets the list query | — |
| 10 | nit | The picker's name comparison differed from the server (final sigma, U+FEFF) | Lowercases per character; U+FEFF is not whitespace. Documented as a hint: the server decides and a 409 is still handled. | — |

Also found while testing: clearing the search unmounted the controls while the full list loaded,
so focus and typing were lost (pre-existing). The controls now hide only in the true empty state.

**Results**:
- Backend: 324 passing (full suite); ruff and mypy clean.
- Frontend: 198 unit tests passing; lint and typecheck clean.
- E2E: 120/120 passing.

## Round 3: 3 important, 1 pre-existing, 4 nits

Verified in the installed Next.js 15.5.29 (`app-router-instance.js`): a `replaceState` dispatches
`ACTION_RESTORE`, and a navigate or restore marks a pending navigation `discarded`. So a late
search write could cancel a click on a note. The timer logic was restructured:

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | A debounced write during a pending navigation cancels it | A capture-phase click on any link cancels the pending write; an unchanged address is never written | organize test "following a link cancels a pending search write" (fails on round-2 code) |
| 2 | important | An old timer could undo a sort or order change | One timer in a ref, cleared by every control; it reads the latest view from a ref | organize test "a sort change mid-search…" |
| 3 | important | Whitespace-only text re-wrote the same URL after every view change | The text is compared by the `q` the URL would show; the timer runs only on text changes | same |
| 4 | pre-existing | A link that kept `q` didn't clear unwritten typing | Any address the component didn't write is authoritative: the pending write is dropped and the box shows its `q` | organize test "an address change from outside…" (fails on round-2 code) |
| 5 | nit | "name unavailable" shown while cached data exists | The cached list wins | — |
| 6 | nit | JS `trim` removes U+FEFF | Explicit trim that keeps it; the create request uses it too | — |
| 7 | nit | `for key share` also delays renames | Commented; a save's transaction is short | — |
| 8 | nit | Missing tests | Added: 422 "Try again" restarts the list; a version-1 cursor is 422; a new picker chip isn't marked deleted before the reload | 3 tests |

**Results**:
- Backend: 50 organize/tags tests passing; ruff and mypy clean.
- Frontend: 202 unit tests passing; lint and typecheck clean.
- E2E: 120/120 (one US1 reset-timing retry).

## Round 4: 3 important, 1 pre-existing, 3 nits

The three important findings were again timing gaps in the delayed search-to-URL write: a link
click that doesn't navigate, Back/Forward, and comparing against a view not committed yet. Four
rounds of patching that timer kept opening new cases, so the timer was removed:

- **No delayed URL writes.** The search box writes the address in its own input event, on every
  key. Writes happen only on `/app` and only when the address would change. Nothing can land
  later and cancel a navigation, so the click and popstate handling is gone.
- **The 300 ms debounce moved to the request.** `note-list` waits for 300 ms of quiet before the
  list query uses the new `q`; clearing the search applies at once. FR-SEARCH-01's debounce is
  unchanged for the user.
- **Changes build on the address just written**, not on the rendered `view`, which commits a
  moment later.
- **Any other address is authoritative** (Back, Forward, links): the box shows its `q`.

| # | Severity | Finding | Fix |
|---|----------|---------|-----|
| 1 | important | The link-click cancel was too broad and could leave unwritten text | No timer to cancel |
| 2 | important | A timer write after Back/Forward or a code navigation | No timer; writes only inside input events on `/app` |
| 3 | important | Compared against the old view right after its own write | Builds on `written` |
| 4 | nit | Whitespace-only `q` in a link caused a self-rewrite | `readListView` treats whitespace-only `q` as none |
| 5 | nit | JS `\s` differs from Python whitespace (U+001C–U+001F, U+0085) | Shared `lib/tags/names.ts` with a Python-style class (unit tested) |
| 6 | pre-existing | The sidebar trimmed tag names with JS `trim` | Uses `trimName` |
| 7 | nit | Doc comments attached to the wrong function | Moved with the helpers to `lib/tags/names.ts` |

**Results**:
- Frontend: 204 unit tests passing; lint and typecheck clean.
- E2E: 120/120 passing at the first attempt.

## Round 5: 2 important, 5 nits

| # | Severity | Finding | Fix |
|---|----------|---------|-----|
| 1 | important | One `replaceState` per key can exceed browser limits (Safari ~100 per 10 s) | One writer (`useListUrl`) owns every write. At most one per 120 ms; the latest is flushed on any pointerdown or keydown outside the box (before anything the user does can navigate); popstate and unmount drop an unwritten one; a refused write is kept for the next flush |
| 2 | important | Typing while a clicked link still loads cancels that link | **Accepted as intended**: the last user action wins, as when typing an address while a page loads. Documented in `useListUrl` |
| 3 | nit | The 300 ms wait also applied to Back, links, and to q alongside a new sort | Only typing waits: typed within the last second under the same sort and filter. Otherwise q applies at once, so an old q is never combined with a new sort |
| 4 | nit | `update()` built on a ref synced in an effect | Builds on the pending write, else the live address |
| 5 | nit | Search `q` was trimmed with JS rules | Shared `lib/text.ts` (`trimPy`, `collapsePy`), used by the list params and tag names |
| 6 | nit | Names the server rejects as blank (zero-width only) still enabled Create and Add | `isBlankName` mirrors the server's `_INVISIBLE` rule |
| 7 | nit | Every write re-renders the sidebar | Bounded by the 120 ms write gap; no change |

Arriving addresses are matched against the writer's own unseen writes. A match is ours; anything
else came from outside and is shown in the box.

**Results**:
- Frontend: 206 unit tests passing; lint and typecheck clean.
- E2E: 120/120 at the first attempt.

## Round 6: 3 important, 3 nits

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | A refused write was already applied by Next.js (its patched `replaceState` dispatches first) and was never retried on its own | The address goes into `unseen` before the call; a refusal re-arms the timer | "a write the browser refuses is tried again…" (fails on round-5 code) |
| 2 | important | `unseen` entries could linger (batched writes ending where they began) and swallow a later Back/Forward | `isOurs` is consulted on every arriving address; popstate clears `unseen` | — |
| 3 | important | The Pinned filter was missing from the typing check | `restOf` includes `pinnedOnly` | "clearing the Pinned filter right after typing…" (fails on round-5 code) |
| 4 | nit | Back right after typing still waited 300 ms | popstate clears `lastTyped` | — |
| 5 | nit | A sidebar tag link's rendered href could be a write behind | The target is built at click time from the live address (after the flush) | — |
| 6 | nit | Activation without a pointer (screen readers) didn't flush first | Capture-phase `click` also flushes | — |

**Results**:
- Frontend: 208 unit tests passing; lint and typecheck clean.
- E2E: 120/120 at the first attempt.

## Round 7: 3 important, 2 pre-existing, 1 nit — design replaced

Every important finding since round 3 came from one design choice: writing the search text into
the address while the user types. Those writes are delayed, throttled or repeated, and they
interact with browser `replaceState` limits and with Next.js internals. Next's patched
`replaceState` applies the address before the browser call, and its `HistoryUpdater` calls
`replaceState` itself on every commit. So the design was replaced instead of patched again:

- **Typing never writes the address.** The list owns the box's text; typing changes only the
  request, after 300 ms of quiet (the older request is aborted).
- **The address takes the text when the user commits it:** Enter, leaving the box, or changing
  the sort or filter. That is one synchronous `replaceState`, inside that user event, applied
  over the live address. A click on a note or link moves focus first, so the write lands before
  the click. There are no timers, no throttling, no retries and no write tracking.
- **An address the list didn't write** (Back, Forward, a link) replaces the text and the
  request at once.
- **Sidebar tag links** build their target at click time (Alt+click is left to the browser).

**Deviation (research R21)**: `q` reaches the URL on commit, not on every key. A reload while
the box still has focus, before Enter, keeps the previous search. Every other control, and Back,
Forward and reload after a commit, behave as specified. The E2E journeys press Enter before
checking the address.

All round-7 findings are about the removed writer (timer retry, refused writes, `unseen`
matching, write budget), except Alt+click (fixed).

**Results**:
- Frontend: 206 unit tests passing; lint and typecheck clean.
- E2E: 120/120 at the first attempt.

## Round 8: 4 important, 2 nits

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | Own-write tracking kept the starting address and old commits, so "Clear search and filter" (or All notes / Pinned) back to one of them was ignored | Only commits not yet arrived are tracked; an arrival consumes its entry and any older ones. Everything else is from outside. | "a link back to an earlier address (Clear search)…" (fails on round-7 code) |
| 2 | important | After Back, one render paired the old q with the new sort | The typed q is kept with the address it belongs to; any other address uses its own q. Arrivals are handled in a layout effect, before paint and before the query subscribes. | "Back never pairs the old search with the new sort" (fails on round-7 code) |
| 3 | important | Where a press doesn't blur the box (iOS tap, middle-click), the search was lost | A capture-phase pointerdown anywhere outside the box commits the text first, synchronously | "a press elsewhere writes the search…" (fails on round-7 code) |
| 4 | important | After a refused write, the next one built on the stale `window.location` | Writes build on the address last asked for (Next.js applies it to the router even when the browser refuses) | — |
| 5 | nit | A quick double-click on the order button counted once | Toggles from the address last asked for | — |
| 6 | nit | The Enter that confirms an IME composition submitted the search | Skipped while `isComposing` | "the Enter that confirms an IME composition…" (fails on round-7 code) |

**Results**:
- Frontend: 210 unit tests passing; lint and typecheck clean.
- E2E: 120/120 at the first attempt.

## Round 9: 2 important, 1 pre-existing, 2 nits — write tracking removed

Both important findings came from the own-write queue (`ours`): entries could linger when
writes ended where they began, and a cleared box was labelled with an address not yet arrived.
The queue was removed:

- **The search box decides the request:** typing after 300 ms, Enter and every control at once.
- **An address feeds the box only from outside:** after Back/Forward (popstate), or when its q
  differs from both the last accepted address and the last committed text. Until a commit
  arrives, the address still shows the previous q; that is not treated as outside.
- **Writes build on `window.location`:** writes are synchronous and happen once per user action,
  so the browser rate limit is unreachable in practice. A refused write is dropped, and the next
  action writes again. This replaces round 8's `lastListAddress`.
- **The outside decision is made during render too:** React runs the query's pending effects
  before a layout-effect update, so an arriving address is never paired with the old text.

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | Lingering `ours` entries hid a later outside address | Queue removed | "toggling the order back and forth…" |
| 2 | important | Clearing after a commit left the list filtered | The request follows the box | "clearing the box after a committed search…" |
| 3 | pre-existing | Screen readers' synthetic click didn't commit | Capture-phase `click` commits too | "a click without a press…" (fails on round-8 code) |
| 4 | nit | Safari's IME-confirming Enter (keyCode 229) | Skipped | "Safari's IME-confirming Enter…" (fails on round-8 code) |
| 5 | nit | Enter on an unchanged address waited 300 ms | Every commit applies the text at once | "Enter applies the search at once…" (fails on round-8 code) |

Found by the E2E run: right after a press committed the box, the old address (still arriving)
was treated as outside. The list redrew the old results, and the "Clear search and filter" link
disappeared from under the click. Fixed by the accepted-q rule above. The unit test forces
Next.js's interim re-render ("while a commit is on its way…", fails without the fix).

**Results**:
- Frontend: 216 unit tests passing; lint and typecheck clean.
- E2E: 120/120.

## Round 10: 3 important, 2 nits — owner decision: search text leaves the URL

Round 10 again found only search-to-address races: a same-address popstate pinned the request,
a commit batched with a link navigation, and the click commit closed the sidebar drawer. Every
important finding since round 3 came from keeping typed text in the address, which Next.js
treats as navigation. The owner chose (2026-12-05) to keep the search text out of the URL.
Research R21 is amended.

- **In the address**: tag filter, sort, order and the pinned view. They are written in place,
  inside the control's own event, built over the live address.
- **Not in the address**: the search text. It stays in the box and is remembered for the tab
  (`lib/notes/search-memory.ts`), so opening a note and coming back keeps it. A reload or a
  shared link starts without it, and `q` in an old link is ignored. Typing searches after
  300 ms (the older request aborted), Enter at once, clearing at once; "Clear search and
  filter" empties the box.
- **Removed**: the commit-on-blur/press logic, outside-address detection, popstate handling,
  the click/pointerdown listeners, and the tag link's click-time href. Round 10's findings all
  concern removed code.

**Results**:
- Frontend: 205 unit tests passing; lint and typecheck clean.
- E2E: 120/120. The journeys now check that the search survives opening a note and Back, and
  that a reload keeps the sort but not the search.

## Round 11: 1 important, 5 nits, 1 pre-existing — simplified design

| # | Severity | Finding | Fix | Test |
|---|----------|---------|-----|------|
| 1 | important | The remembered search outlived sign-out, so the next account on the tab saw it | Cleared on sign-out and whenever the session ends | session-context "signing out here…" (fails on round-10 code) |
| 2 | nit | Sort/order/filter within 300 ms of typing sent the old text first | Every control applies the box text at once | "a sort change applies the typed text at once…" (fails on round-10 code) |
| 3 | nit | Safari's IME-confirming Enter (keyCode 229) searched early | Check restored | "Safari's IME-confirming Enter…" (fails on round-10 code) |
| 4 | nit | A refused `replaceState` threw into the click handler | try/catch restored | n/a |
| 5 | nit | Ctrl/Cmd-click on "Clear search and filter" emptied this tab's search | Plain left clicks only | "a Ctrl-click on Clear search and filter…" |
| 6 | nit | A tag link clicked in the same frame as a sort change could miss the new sort | Accepted: one-frame window, and the sort is one click away | n/a |
| 7 | pre-existing | From a note page, sidebar links open the list with the default sort | Deferred to US7 (layout polish) | n/a |

**Results**:
- Frontend: 208 unit tests passing; lint and typecheck clean.
- E2E: 120/120.

## Round 12: no important findings — gate passed (2026-12-05)

None of the findings blocks the gate. They are recorded for later:

| # | Severity | Finding | Decision |
|---|----------|---------|----------|
| 1 | nit | A sort change within 300 ms of typing can still send two requests in the real app: Next applies the address in a transition, after the text | Accepted: brief, and the final results are right. Revisit with US7 polish |
| 2 | nit | A session expiry followed by signing back in as the same account forgets the remembered search after leaving the list | Accepted: clearing on every session end is the safe side |
| 3 | pre-existing | After the browser refuses an address write (Safari rate limit), the list and the address can disagree until reload | Deferred to US7: needs extreme click rates |
| 4 | pre-existing | "Clear search and filter" adds a duplicate history entry when only the search was active | Deferred to US7 (navigation polish) |
| 5 | pre-existing | Some Android keyboards send Enter as keyCode 229, so Enter waits the 300 ms | Accepted: the search still runs after 300 ms |

**Verdict**: T095 passed. US3 is complete.
