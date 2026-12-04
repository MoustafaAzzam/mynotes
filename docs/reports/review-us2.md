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
