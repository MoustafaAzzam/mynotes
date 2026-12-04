# T079 — US2 review

## Round 1
A fresh-context `/code-review high` of `d48546d..d58da7c` found 8 important findings and 2 nits. All were accepted and fixed:

| # | Finding | Fix |
|---|---|---|
| 1 | DB size check (`pg_column_size` ≤ 1 MiB) measures differently from the API's 1 MB rule, so valid notes could fail with a 500 | The DB limit is now a 2 MiB backstop on `octet_length(content::text)`; the API's 1 MB rule (413) stays authoritative. Integrity violations (23514/23502) map to 422 instead of 500 (`deps.db_error_to_app_error`, unit-tested and checked against a real asyncpg error) |
| 2 | Back-button guard lost when typing continued during a new note's first save | The new-note page moves to the note's address only when nothing is unsaved; until then it stays guarded (component test) |
| 3 | A slow first save could rewrite the address of the page the user had moved to | The address change is an effect cancelled on unmount |
| 4 | `isAllowedHref` used `new URL()`, accepting `https:example.com`, which the server rejects | It now applies the server's string rule; 15 cases tested |
| 5 | Reopening a note could show a stale cached copy, causing false conflicts | The note is always refetched on open; only data saved in the last few seconds is used without waiting |
| 6 | Pasted HTML could carry attributes the server rejects; deep nesting gave an unexplained 422 | An `AllowListGuard` plugin normalizes ordered-list start/type, code language, link class/title/target/rel and image alt; `validateDraft` blocks nesting deeper than 20 with a message |
| 7 | FR-NOTE-11: the creation time was never shown | The editor shows "Created … · Last saved …" in local time |
| 8 | `history.replaceState` kept Next's `new` route tree, so Back could show an empty editor | Replaced by `router.replace`, with a "just saved" hand-off so the badge still reads Saved; E2E presses Back to the note |
| 9 (nit) | A 422 on a field without an inline slot showed nothing | Shown as an alert: "MyNotes didn't accept this note…" |
| 10 (nit) | List index directions didn't match `is_pinned desc, updated_at desc, id desc` | Index directions now match; US3 (T090) must confirm the other sorts with EXPLAIN |

Checks after the fixes: backend 240 passed / 39 skipped; pgTAP 47; frontend unit 177; typecheck and lint clean; E2E 96/96 (6 projects).

Known limits, not fixed here: signing out from the account menu while the editor is dirty isn't guarded; `beforeunload` is the only protection when the session switches accounts.

## Round 2
A fresh-context `/code-review high` of the round-1 fixes (`d58da7c..36bba95`) found 5 important findings and 3 nits, all about the new-note address change and reopening a note. All were accepted:

| # | Finding | Fix |
|---|---|---|
| 1 | The open-time refetch could fail after the editor was showing and replace it, unsaved typing included, with an error screen | `ExistingNoteScreen` hands the note to the editor once; later refetch results and errors never reach a mounted editor |
| 2 | `router.replace` after the first save remounted the editor: typing during the route change was lost, with focus, caret and undo | Back to `history.replaceState`, which keeps the editor mounted. Round 1's Back/Forward concern is handled where it arises: `NewNoteScreen` restored at a note's address shows that saved note. E2E presses Back to the note |
| 3 | An open-time GET finishing after a save could put an older version in the cache | Saves cancel in-flight GETs for the note, and an older version never replaces a newer one in the cache |
| 4 | `docDepth` spread every child into `Math.max`, so a huge paste could crash the editor | A loop; tested with 200,000 paragraphs |
| 5 | A first save finishing while the "Discard?" dialog was open navigated away under it | The address change waits while the dialog is open |
| 6 (nit) | DB rule violations mapped to 422 left no log | Logged with SQLSTATE and constraint name (in the US3 commit, which also edits `deps.py`) |
| 7 (nit) | `AllowListGuard` walked the whole document on every keystroke | Runs only for pasted or dropped content |
| 8 (nit) | `isAllowedHref` counted UTF-16 units, the server counts code points | Counts code points; tested |

Checks after the fixes: frontend unit 180; typecheck and lint clean; E2E 96/96 (6 projects).

## Round 3
A fresh-context `/code-review high` of the round-2 fixes (`36bba95..7ce2ffe`) found 2 important findings and 3 nits. All were accepted:

| # | Finding | Fix |
|---|---|---|
| 1 | `NewNoteScreen` read `window` during the server render, so a direct load or reload of `/app/notes/new` failed on the server. It was hidden because the browser rendered the page itself instead: the server log had 36 `window is not defined` errors from one E2E run | The restore check reads `window` only in the browser (a restore is always a client render). After the rebuild, a full E2E run logs no server errors |
| 2 | Limiting `AllowListGuard` to paste/drop missed input rules: typing `2000000. ` starts a list the server rejects | The guard runs on every change but checks only the changed range (`findDiffStart`/`findDiffEnd`), which keeps typing cheap; a unit test types the shortcut |
| 3 (nit) | Awaiting the cache update kept `inFlight` set, so an immediate second Save could be dropped | The cache update is not awaited |
| 4 (nit) | The tab title stayed "New note" after the address change | Set to "Note · MyNotes" together with the address |
| 5 (nit) | A test comment had the wrong lengths | Corrected |

Checks after the fixes: frontend unit 181; typecheck and lint clean; E2E 96/96 with no server render errors.

## Round 4
A fresh-context `/code-review high` of the round-3 fixes (`7ce2ffe..756564b`) found 1 important finding and 1 nit; it confirmed the `typeof window` guard and the un-awaited cache update are correct.

| # | Finding | Fix |
|---|---|---|
| 1 | When a change removed the last block, the guard's range ran past the end of the document and threw, so Backspace into an empty last paragraph did nothing | The range is capped at the document size; nothing to check when it is empty. A unit test deletes a trailing block both ways |
| 2 (nit) | A Back/Forward restore showed the saved note under a "New note" tab | `NewNoteScreen` sets the title when it restores a saved note |

Checks after the fixes: frontend unit 182; typecheck and lint clean; E2E 96/96 with no server errors.

## Round 5 — gate passed
A fresh-context `/code-review high` of the round-4 fixes (`756564b..0fffc54`) found no blocking or important findings; it confirmed the range fix is correct. Two nits are carried into US3, not fixed here:
- After a Back/Forward restore, Next.js may re-apply the route's "New note" title after the screen sets its own; this is untested.
- "Note · MyNotes" is written in two places instead of coming from the layout's title template.

**T079 complete**: five review rounds; every important finding resolved.
