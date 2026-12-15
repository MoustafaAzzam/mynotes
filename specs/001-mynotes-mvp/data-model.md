# Data Model: MyNotes MVP

**Feature**: `001-mynotes-mvp` | **Date**: 2026-12-02 | **Plan**: [plan.md](./plan.md)

Sources: [spec.md](./spec.md) and the owner's [database-spec.md](./database-spec.md) (merged
2026-12-02; table and column names follow it).

All application tables live in schema **`app`** (not exposed to the Supabase Data API, see
research R3). Identity lives in Supabase's `auth.users`; Auth is authoritative for user id and
email. All ids are `uuid` with `default gen_random_uuid()` unless noted. All timestamps are
`timestamptz not null default now()` in UTC unless noted. Extensions: `pgcrypto`, `pg_trgm`. No
soft-delete columns (no Trash in the MVP). Supabase Vault is not used (no database-managed secrets
in the MVP).

## Entity overview

```text
auth.users 1─1 app.profiles
auth.users 1─* app.notes 1─* app.note_attachments (attached)
auth.users 1─* app.note_attachments (staged, note_id null)
auth.users 1─* app.tags
app.notes *─* app.tags   via app.note_tags (same owner enforced by composite FKs)
app.storage_cleanup_jobs        (durable outbox, fed by triggers; worker-only)
app.account_deletion_requests   (one per user; worker-advanced)
app.audit_events                (privileged and security-relevant actions)
```

Every user-owned table has `user_id uuid not null references auth.users(id) on delete cascade`
(for profiles the key is `id`). **Ownership is immutable**: `authenticated` is granted
`update` only on the mutable columns listed per table, never on `user_id`/`id`, and policies
use both `using` and `with check` on `user_id = auth.uid()`.

## Tables

### app.profiles
| Column | Type | Rules |
|---|---|---|
| id | uuid PK | = `auth.users.id`, FK `on delete cascade` |
| display_name | text null | trimmed, 1–80 chars when set (`check`) |
| avatar_path | text null | object path in bucket `profile-avatars` (`{user_id}/{avatar_id}/{safe_filename}`); never a URL |
| created_at, updated_at | timestamptz | `updated_at` maintained by trigger |

- Created by an `AFTER INSERT ON auth.users` trigger (`security definer`, `on conflict do
  nothing`). `display_name` is seeded from the OAuth `full_name` metadata when present.
- **Failure handling** (database-spec §5): if the trigger did not create the row, the API's
  `GET /profile` performs an idempotent `insert … on conflict do nothing` for the authenticated
  user before reading, so a missing profile self-heals.
- No email, password or auth secret is stored. The API reads the email from the verified JWT
  (FR-PROFILE-04).
- Updatable columns: `display_name`, `avatar_path`.

### app.notes
| Column | Type | Rules |
|---|---|---|
| id | uuid PK | |
| user_id | uuid not null | FK auth.users cascade; immutable |
| title | text not null | `char_length(btrim(title)) between 1 and 200` |
| content | jsonb not null | Tiptap/ProseMirror doc; `pg_column_size(content) <= 1048576` |
| content_text | text not null | server-derived plain text; `btrim(content_text) <> ''` |
| title_sort | text | `generated always as (lower(title)) stored` |
| color | text null | `check (color in ('red','orange','yellow','green','teal','blue','purple','pink'))` |
| is_pinned | boolean not null | default false |
| version | bigint not null | default 1, `check (version > 0)`; +1 on every content save |
| created_at | timestamptz | immutable |
| updated_at | timestamptz | set on every successful Save (title, content, pin, color, tags or attachments changed) |

- `unique (id, user_id)` (target for the composite FKs)
- Updatable columns: `title`, `content`, `content_text`, `color`, `is_pinned`, `version`,
  `updated_at`.
- **Consistency of `content` and `content_text`**: both are written only by the API's save
  path, which derives `content_text` from `content` in the same statement. Tests assert
  `derive(content) = content_text` for saved notes.
- Text may be in any language, including Arabic or mixed Arabic/English; it is stored exactly
  as typed (no transliteration or normalization), see research R12.

### app.tags
| Column | Type | Rules |
|---|---|---|
| id | uuid PK | |
| user_id | uuid not null | FK auth.users cascade; immutable |
| name | text not null | display name; `char_length(btrim(name)) between 1 and 50` |
| normalized_name | text not null | `generated always as (lower(regexp_replace(btrim(name), '\s+', ' ', 'g'))) stored` |
| created_at, updated_at | timestamptz | `updated_at` maintained by trigger |

- `unique (user_id, normalized_name)` → `DUPLICATE_TAG`. Normalization rule: NFC (applied by
  the API), trim, collapse internal whitespace, lowercase (case-insensitive for Latin letters;
  Arabic has no case and is compared as typed).
- `unique (id, user_id)`
- Updatable columns: `name`.

### app.note_tags
| Column | Type | Rules |
|---|---|---|
| note_id | uuid not null | |
| tag_id | uuid not null | |
| user_id | uuid not null | owner of both sides; immutable |
| created_at | timestamptz | |

- PK `(note_id, tag_id)`; index `(tag_id, note_id)`
- FK `(note_id, user_id) → app.notes(id, user_id) on delete cascade`
- FK `(tag_id, user_id) → app.tags(id, user_id) on delete cascade`
- ⇒ The database itself makes cross-user tagging impossible (FR-SEC-03, database-spec §2
  "composite ownership-aware keys"). Deleting a tag or note removes only its assignments
  (FR-TAG-04). There are no updates (insert/delete only).

### app.note_attachments
| Column | Type | Rules |
|---|---|---|
| id | uuid PK | |
| user_id | uuid not null | FK auth.users cascade; immutable |
| note_id | uuid null | null while staged |
| bucket_id | text not null | `check (bucket_id = 'note-attachments')` |
| object_path | text not null unique | `{user_id}/{id}/{safe_filename}` (see Storage) |
| original_filename | text not null | sanitized display name (may contain any Unicode, e.g. Arabic), ≤ 255 bytes |
| content_type | text not null | **sniffed** type, not the client's claim |
| size_bytes | bigint not null | `> 0` and `<= 52428800` (DB hard cap; configurable API limit 10 MiB) |
| status | text not null | `check (status in ('staged','attached'))` |
| expires_at | timestamptz null | `now()+24h` while staged; null once attached |
| created_at, updated_at | timestamptz | `updated_at` maintained by trigger |

- FK `(note_id, user_id) → app.notes(id, user_id) on delete cascade` (attachment and note always
  have the same owner).
- `check ((status = 'staged' and note_id is null and expires_at is not null) or (status = 'attached' and note_id is not null and expires_at is null))`
- `check (object_path like user_id::text || '/' || id::text || '/%')` (path bound to its owner and id)
- Indexes `(note_id)`, `(user_id, status, expires_at)`
- At most 20 attached per note — enforced in the service inside the save transaction
  (`ATTACHMENT_LIMIT`).
- Updatable columns: `note_id`, `status`, `expires_at`, `updated_at`.
- **No `deletion_pending` status** (proposed in database-spec §2): removal deletes the row,
  and the `AFTER DELETE` trigger records `object_path` in `storage_cleanup_jobs` in the same
  transaction. No reachable state needs it, because uploads go through the API (research R9).

### app.storage_cleanup_jobs
| Column | Type | Rules |
|---|---|---|
| id | uuid PK | |
| user_id | uuid not null | owner of the object; **no FK** (must survive account deletion) |
| bucket_id | text not null | `note-attachments` or `profile-avatars` |
| object_path | text not null | exact path recorded at enqueue time |
| reason | text not null | `attachment_deleted`, `avatar_replaced`, `avatar_reserved` (a new avatar's path, queued before upload; also its upload permit while untried and not yet due), `account_deleted` |
| status | text not null | `check (status in ('pending','completed'))`, default `pending` |
| attempt_count | integer not null | default 0 |
| next_attempt_at | timestamptz not null | default now() |
| last_error_code | text null | short code only (e.g. `STORAGE_TIMEOUT`, `STORAGE_5XX`); never raw error text |
| created_at | timestamptz | |
| completed_at | timestamptz null | |

- `check (object_path like user_id::text || '/%')`. The worker re-checks this prefix before
  deleting and deletes **only** that exact path (database-spec §8).
- Index `(status, next_attempt_at)`
- No privileges for `authenticated`/`anon`. Only `security definer` triggers insert, and only
  the worker (service connection) reads and updates.

### app.account_deletion_requests
| Column | Type | Rules |
|---|---|---|
| user_id | uuid PK | **no FK** (must survive auth user deletion) |
| status | text not null | `requested` → `storage_purged` → `auth_deleted` → `completed` |
| attempt_count | integer not null | default 0 |
| next_attempt_at | timestamptz not null | |
| last_error_code | text null | code only |
| requested_at | timestamptz | |
| completed_at | timestamptz null | |

- `authenticated` may `insert` only its own row (`user_id = auth.uid()`) and `select` it.
- After completion only the user id and timestamps remain: no email, name or content.

### app.audit_events
| Column | Type | Rules |
|---|---|---|
| id | bigint identity PK | |
| actor | text not null | `user:{uid}` or `job:{name}` |
| action | text not null | e.g. `account.deletion_requested`, `storage.object_deleted`, `auth.user_deleted` |
| subject_user_id | uuid null | no FK |
| metadata | jsonb not null | non-sensitive only (counts, ids, bucket) |
| created_at | timestamptz | |

- Insert-only from the API (own events) and the worker. No updates or deletes are granted.

## Indexes (validated with `EXPLAIN` in the phase that introduces each query)

| Index | Serves |
|---|---|
| `notes (user_id, is_pinned desc, updated_at desc, id desc)` | default list, sort by modified |
| `notes (user_id, is_pinned desc, created_at desc, id desc)` | sort by created |
| `notes (user_id, is_pinned desc, title_sort, id)` | sort by title |
| GIN `gin_trgm_ops` on `notes.title` and `notes.content_text` | substring search (R12) |
| `tags unique (user_id, normalized_name)` | uniqueness + lookup |
| `note_tags (tag_id, note_id)` | tag filter |
| `note_attachments (note_id)`, `(user_id, status, expires_at)` | note load, staged-expiry purge |
| `storage_cleanup_jobs (status, next_attempt_at)` | worker polling |

The list query reads each pinned group separately (`is_pinned = true`, then `false`), so each
keyset index is scanned forwards or backwards for either sort direction; no separate asc/desc
copies are needed (no redundant indexes, database-spec §10). Plans are recorded in
`docs/reports/T084.md`.

## Triggers and functions

| Trigger | Purpose |
|---|---|
| `auth.users AFTER INSERT → app.handle_new_user()` | create the profile (idempotent) |
| `app.note_attachments AFTER DELETE → app.enqueue_attachment_cleanup()` | insert a `storage_cleanup_jobs` row with the exact `object_path` (covers removal on save, note-deletion cascades, staged-expiry purge) |
| `app.profiles AFTER UPDATE OF avatar_path → app.enqueue_avatar_cleanup()` | enqueue the old avatar path when it changes or is removed |
| `BEFORE UPDATE → app.touch_updated_at()` on profiles, tags, note_attachments | maintain `updated_at` |

`notes.updated_at` and `version` are set **explicitly** by the save SQL (not by a trigger).
All note changes, including pin, color and tags, go through Save (research R7), so every save
bumps both. `note_tags` rows are replaced inside the same save transaction.

## Row Level Security (all `app.*` tables: `enable` + `force row level security`)

| Table | select | insert (with check) | update (using + with check) | delete |
|---|---|---|---|---|
| profiles | `id = auth.uid()` | `id = auth.uid()` (self-heal path) | `id = auth.uid()` | — |
| notes | `user_id = auth.uid()` | `user_id = auth.uid()` | `user_id = auth.uid()` | `user_id = auth.uid()` |
| tags | owner | owner | owner | owner |
| note_tags | owner | owner (+ composite FKs) | — | owner |
| note_attachments | owner | owner | owner (+ composite FK) | owner |
| account_deletion_requests | `user_id = auth.uid()` | `user_id = auth.uid()` | — | — |
| audit_events | — | `actor = 'user:' \|\| auth.uid()` | — | — |
| storage_cleanup_jobs | — | — | — | — |

Grants: `revoke all on schema app from public, anon`; `grant usage on schema app to authenticated`;
column-level `update` grants as listed per table. Role `mynotes_api` (`login noinherit`) is
granted `authenticated` only.

**Verification** (database-spec §4): pgTAP tests use two users (A, B). For every table they
prove that B cannot select, insert associations to, update or delete A's rows, cannot change
`user_id`, and cannot touch `storage_cleanup_jobs`. The RLS spike (research R2) repeats the key
cases through the **actual FastAPI `user_tx` mechanism**.

### Storage (buckets `note-attachments`, `profile-avatars`; both `public = false`)

Object paths are user-scoped and non-guessable: `{user_id}/{uuid}/{safe_filename}`. The
`safe_filename` is an **ASCII slug** of the sanitized name (letters, digits, `-`, `_`, `.`, at
most 100 chars, e.g. `report-q3.pdf`; non-ASCII names such as Arabic become `file.<ext>`).
The original filename is never the key, and Unicode stays in `original_filename` for display.

| Operation on `storage.objects` | Policy |
|---|---|
| select / delete | `bucket_id in ('note-attachments','profile-avatars') and (storage.foldername(name))[1] = auth.uid()::text` |
| insert (note-attachments) | prefix check **and** `exists (select 1 from app.note_attachments a where a.object_path = name and a.user_id = auth.uid() and a.status = 'staged')` |
| insert (profile-avatars) | prefix check |
| update | none (objects are immutable; replace = new key) |

Bucket settings: `note-attachments.file_size_limit = 10MB`, `profile-avatars.file_size_limit = 2MB`,
`allowed_mime_types` = the allow-lists from research R9.

## State transitions

### Note editor (client; state names per frontend-spec §6)
```text
clean ──edit (title/content/pin/color/tags/attachments)──▶ dirty ──Save──▶ saving ──200/201──▶ saved
  ▲                                                          ▲  │                              │
  └──────────── undo back to baseline ───────────────────────┘  │                     next edit ▼
                                                                │                            dirty
                     ├─ network/5xx/429 ──▶ error ──Retry──▶ saving   (draft + staged attachment ids kept)
                     ├─ 409 ──▶ conflict ──compare──▶ { Load latest ──▶ clean
                     │                                  Use my version ──▶ dirty (rebased on server version; Save to overwrite)
                     │                                  Copy my text (stays in conflict) }
                     ├─ 401 after one refresh ──▶ [sessionExpired overlay] ──re-login──▶ previous state
                     └─ 404 ──▶ [deletedElsewhere overlay] (content kept for copy)
```
A new note (`/app/notes/new`) has no server row until its first successful `POST /notes`.

### Attachment (database-spec §7, adapted to uploads through the API)
```text
POST /attachments: validate + sniff ─▶ insert row (staged, expires_at=+24h) ─▶ upload bytes
   ├─ upload failed ─▶ [row deleted → cleanup job (no-op if absent)]
   └─ ok ─▶ staged ──note saved with its id──▶ attached ──removed on save / note deleted──▶ [row deleted → cleanup job]
              ├─ discarded before save (DELETE /attachments/{id}) ─▶ [row deleted → cleanup job]
              └─ expires_at passed (worker) ─▶ [row deleted → cleanup job]
```

### Account deletion request
```text
requested ──objects under {user_id}/ removed (both buckets)──▶ storage_purged ──admin delete auth user──▶ auth_deleted ──▶ completed
   (each step: retry with backoff; app rows vanish via ON DELETE CASCADE at auth_deleted)
```

### Storage cleanup job
```text
pending ──prefix verified, delete OK or 404──▶ completed
   └── error ─▶ attempt_count+1, last_error_code, next_attempt_at = now() + min(2^(attempts−1) min, 6h) ─▶ pending  (alert log at attempts ≥ 10)
```

## Validation rules (API layer, mirrored in the client where useful)

| Field | Rule | Error |
|---|---|---|
| note.title | NFC normalize, trim; 1–200 chars | `VALIDATION_ERROR` |
| note.content | allow-listed nodes/marks; safe href schemes; depth ≤ 20; ≤ 1 MB; derived text non-blank | `VALIDATION_ERROR` / `PAYLOAD_TOO_LARGE` |
| note.color | one of 8 tokens or null | `VALIDATION_ERROR` |
| tag.name | NFC, trim, collapse spaces; 1–50 chars; unique per user by `normalized_name` | `VALIDATION_ERROR` / `DUPLICATE_TAG` |
| tag_ids / attachment_ids | ≤ 50 / ≤ 20, all owned | `NOT_FOUND` (no existence leak) / `ATTACHMENT_LIMIT` |
| profile.display_name | trim; 1–80 chars or null | `VALIDATION_ERROR` |
| avatar | jpeg/png/webp sniffed, ≤ 2 MiB | `UNSUPPORTED_MEDIA_TYPE` / `PAYLOAD_TOO_LARGE` |
| attachment | allow-list (R9), sniffed = declared = extension, ≤ 10 MiB; filename sanitized (no path segments, control chars) | `UNSUPPORTED_MEDIA_TYPE` / `PAYLOAD_TOO_LARGE` |
| list query | `q` ≤ 200 chars (any script); `limit` 1–100; `sort ∈ {updated_at, created_at, title}`; `order ∈ {asc, desc}` | `VALIDATION_ERROR` |
