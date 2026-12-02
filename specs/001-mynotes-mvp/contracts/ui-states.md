# UI State Contract: MyNotes MVP

**Feature**: `001-mynotes-mvp` | **Spec**: [spec.md](../spec.md) §UX states, FR-UI-03

Every state below must be reachable, visually distinct, announced to assistive technology, and
covered by at least one automated test (Vitest+RTL for the component, Playwright where noted).

| # | State | Trigger (API / client) | What the user sees | Actions offered | a11y | Test |
|---|---|---|---|---|---|---|
| 1 | Loading notes | `GET /notes` in flight, first page | Skeleton list items | — | `aria-busy="true"` on list | RTL |
| 2 | No notes yet | `GET /notes` → `items: []`, no `q`/`tag_id` | Illustration + "No notes yet" | **New note** | heading + button | RTL, E2E |
| 3 | No search results | `items: []` with `q` or `tag_id` | "No notes match '…'" | **Clear search / filter** | `role="status"` | RTL, E2E |
| 4 | Editor `clean` / `saved` | after load (`clean`) or `200/201` save (`saved`) | Badge "Saved · <relative time>" (`saved`) or none (`clean`); Save disabled | — | `role="status"` polite | RTL |
| 5 | Editor `dirty` | draft (title, content, pin, color, tags, attachments) differs from the last persisted baseline | Badge "Unsaved changes" (dot); Save enabled | **Save** (Ctrl/Cmd+S) | `role="status"` polite | RTL, E2E |
| 6 | Editor `saving` | save request in flight | Badge "Saving…"; Save shows spinner and is disabled; editor stays editable | — | `aria-busy` on Save | RTL |
| 7 | Editor `error` (save failed) | network error, 5xx, 429 | Badge "Couldn't save"; inline alert with reason; draft and staged attachments kept | **Retry** | `role="alert"` | RTL, E2E (offline route) |
| 8 | Validation error | client check or `422 VALIDATION_ERROR` (`details.fields`) | Field-level messages ("Title is required", "Content is required") | fix field | `aria-invalid` + `aria-describedby` | RTL |
| 9 | Editor `conflict` | `409 NOTE_VERSION_CONFLICT` | Panel: "This note was changed on another device at <time>." with a read-only side-by-side **compare** (server vs. mine: title, pin, color, tags, attachments, plain text) | **Load latest** (confirm discards local), **Use my version** (rebases draft → `dirty`; overwrite happens only on the next Save), **Copy my text** | focus-trapped `AlertDialog`; compare columns labelled | RTL, E2E (two contexts) |
| 10 | Deleted elsewhere | `404` on save of existing note | Dialog: "This note no longer exists." | **Copy my text**, **Close** | `AlertDialog` | RTL |
| 11 | Unsaved-changes navigation guard | navigation/close while dirty | Dialog "Discard unsaved changes?" (native prompt on tab close) | **Stay**, **Discard** | `AlertDialog` | RTL, E2E |
| 12 | Upload in progress | `POST /attachments` in flight | Chip with filename + progress bar | **Cancel** | `role="progressbar"` + value | RTL |
| 13 | Upload failed | 413 / 415 / network | Chip in error style with reason ("Larger than 10 MB", "File type not allowed") | **Retry** (network only), **Remove** | `role="alert"` | RTL, E2E |
| 14 | Upload complete | `201` | Chip with type icon/thumbnail; marked "Pending save" until note saved | **Remove** | — | RTL |
| 15 | Delete confirmation (note) | user chooses Delete | Dialog: "Delete permanently? This can't be undone." | **Cancel** (default focus), **Delete** (destructive) | `AlertDialog` | RTL, E2E |
| 16 | Delete confirmation (account) | Settings → Delete account | Dialog requiring typing `DELETE` | **Cancel**, **Delete account** (enabled when typed) | `AlertDialog` | RTL, E2E |
| 17 | Authentication expired | `401` after one refresh attempt | Modal "Session expired — sign in to continue"; editor stays mounted with content | **Sign in** (inline) | `AlertDialog` | RTL, E2E |
| 18 | Network / service failure | fetch error / 5xx on reads | Inline error panel "Can't reach MyNotes" | **Try again** | `role="alert"` | RTL |
| 19 | Success feedback | tag created/renamed/deleted, profile saved, attachment removed, note deleted | Toast (auto-dismiss 4 s) | Undo **not** offered for deletes | `role="status"` | RTL |
| 20 | Rate limited | `429` | Toast "Too many requests, try again shortly" | — | `role="status"` | RTL |

Rules:
- Never show "Saved" unless the last save response was 2xx for exactly the current content
  (SC-003).
- No autosave of anything (frontend-spec §6 rule 1; owner decision 2026-12-02). Pin, color and
  tag changes are draft edits that make the editor `dirty` and are persisted only by Save. In
  the list, the pin and color indicators are display-only.
- Modal dialogs are used only for states 9, 10, 11, 15, 16 and 17. Everything else uses inline
  or toast feedback (frontend-spec §2).
- Error messages never include server internals. The error's `request_id` is shown under
  "Details" for support.
