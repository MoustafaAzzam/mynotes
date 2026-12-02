# MyNotes — Database and Supabase Specification (source document)

> **Incorporated into `specs/001-mynotes-mvp` on 2026-12-02.** The original text is preserved
> below unchanged. The binding design is [data-model.md](./data-model.md) (tables,
> constraints, RLS, storage) and [research.md](./research.md). Resolutions by the project owner
> and design review:
>
> | Topic | Resolution | Recorded in |
> |---|---|---|
> | `001-product`, `003-backend` references | = [spec.md](./spec.md) and [backend-spec.md](./backend-spec.md) | — |
> | Table and column names (§2) | **Adopted**: `user_id`, `content`, `version bigint`, `tags.normalized_name` (+ `updated_at`), `note_attachments` (`bucket_id`, `object_path`, `original_filename`, `content_type`, `updated_at`), `storage_cleanup_jobs` (`last_error_code`) | data-model.md |
> | `note_tags` same-owner rule (§2, §4) | Composite ownership-aware FKs via a `user_id` column on `note_tags` | data-model.md |
> | Attachment status (§2, §7) | `staged → attached`. No `deletion_pending`: removal deletes the row and enqueues the exact path in the same transaction. Steps 1–3 of §7 are replaced by a single API upload (owner decision on the backend spec, research R9). | data-model.md, research R9 |
> | Ownership immutability (§2, §4) | Column-level update grants exclude `user_id`; policies use `using` + `with check` | data-model.md |
> | Profile creation (§5) | `auth.users` trigger + idempotent self-heal in `GET /profile` | data-model.md |
> | Buckets and paths (§6) | **Adopted**: `note-attachments`, `profile-avatars`, `{user_id}/{uuid}/{safe_filename}`; safe filename = ASCII slug (Unicode such as Arabic is kept only in `original_filename`) | data-model.md |
> | Cleanup worker scope (§8) | Deletes only the exact recorded path, after re-verifying the `{user_id}/` prefix | data-model.md, research R10 |
> | Search language (§9) | **Owner: Arabic (and mixed) notes expected; plain matching** (no diacritic or letter-form normalization). Language-agnostic substring search via trigram indexes rather than `tsvector` (stemming configs don't fit Arabic+English substring needs). Arabic test cases are required. | research R12 |
> | Index candidates (§10) | Adopted, adjusted to keyset ordering; each validated with `EXPLAIN` | data-model.md |
> | Migration testing (§11) | **Owner: separate free Supabase test project** (`mynotes-test`, eu-west-1). The workflow applies migrations and runs the DB tests there before the production approval gate. | research R5 |
> | Vault (§12) | Not used in the MVP (no database-managed secrets needed) | research R18 |
> | Backup and recovery (§13) | Pre-production checklist, restore rehearsal on the test project | research R20 |

---

**Version:** 1.0.0
**Status:** Draft technical specification based on approved product requirements
**Platform:** Supabase PostgreSQL, Supabase Auth, Supabase Storage, Supabase Vault where appropriate
**Depends on:** `specs/001-product/spec.md`, `specs/003-backend/spec.md`

## 1. Purpose and scope

Define persistent entities, relationships, constraints, indexes, RLS, migrations, storage buckets/policies, search representation, and cleanup workflows.

Supabase Auth owns authentication identities. PostgreSQL application tables own profile and notes-domain data. Supabase Storage owns binary file objects.

## 2. Data model

### `profiles`
- `id UUID PRIMARY KEY` — references `auth.users(id)` with deliberate delete behavior.
- `display_name TEXT` — nullable or required according to profile UX validation.
- `avatar_path TEXT` — nullable storage object path, not a public URL.
- `created_at TIMESTAMPTZ NOT NULL`.
- `updated_at TIMESTAMPTZ NOT NULL`.

The profile ID is the Auth user ID. Do not duplicate password or authentication secrets in this table.

### `notes`
- `id UUID PRIMARY KEY`.
- `user_id UUID NOT NULL` — references `auth.users(id)`.
- `title TEXT NOT NULL`.
- `content JSONB NOT NULL` — structured rich-text document.
- `content_text TEXT NOT NULL` — normalized searchable text extracted from the structured document.
- `color TEXT NULL` — constrained to supported palette tokens.
- `is_pinned BOOLEAN NOT NULL DEFAULT FALSE`.
- `version BIGINT NOT NULL DEFAULT 1` — optimistic concurrency.
- `created_at TIMESTAMPTZ NOT NULL`.
- `updated_at TIMESTAMPTZ NOT NULL`.

Constraints:
- Trimmed title must not be empty.
- `content_text` must contain meaningful non-whitespace content for a saved note.
- Version must be positive.
- User ownership must be immutable through normal note update operations.
- No `deleted_at` field for the MVP because deletion is permanent and there is no Trash.

### `tags`
- `id UUID PRIMARY KEY`.
- `user_id UUID NOT NULL`.
- `name TEXT NOT NULL`.
- `normalized_name TEXT NOT NULL`.
- `created_at TIMESTAMPTZ NOT NULL`.
- `updated_at TIMESTAMPTZ NOT NULL`.
- Unique constraint on `(user_id, normalized_name)`.

### `note_tags`
- `note_id UUID NOT NULL`.
- `tag_id UUID NOT NULL`.
- Composite primary key `(note_id, tag_id)`.
- Foreign keys with deliberate cascade behavior.
- Ensure tag and note have the same owner. This must be enforced through a safe database design (for example, composite ownership-aware keys/constraints or a trusted transaction/service check backed by RLS); do not rely solely on the frontend.

### `note_attachments`
- `id UUID PRIMARY KEY`.
- `user_id UUID NOT NULL`.
- `note_id UUID NULL` — null while staged; populated when associated with a saved note.
- `bucket_id TEXT NOT NULL`.
- `object_path TEXT NOT NULL UNIQUE`.
- `original_filename TEXT NOT NULL` — sanitized display name.
- `content_type TEXT NOT NULL`.
- `size_bytes BIGINT NOT NULL`.
- `status TEXT NOT NULL` — constrained lifecycle such as `staged`, `attached`, `deletion_pending`.
- `created_at TIMESTAMPTZ NOT NULL`.
- `updated_at TIMESTAMPTZ NOT NULL`.
- `expires_at TIMESTAMPTZ NULL` for staged upload expiry.

The database must ensure that an attachment and its associated note belong to the same user, using an ownership-aware relationship or equivalent robust constraint.

### `storage_cleanup_jobs` (or equivalent outbox)
- `id UUID PRIMARY KEY`.
- `user_id UUID NOT NULL`.
- `bucket_id TEXT NOT NULL`.
- `object_path TEXT NOT NULL`.
- `status TEXT NOT NULL`.
- `attempt_count INTEGER NOT NULL DEFAULT 0`.
- `next_attempt_at TIMESTAMPTZ`.
- `last_error_code TEXT NULL` — never store secret-bearing error text.
- `created_at TIMESTAMPTZ NOT NULL`.
- `completed_at TIMESTAMPTZ NULL`.

This durable queue supports reliable object cleanup after permanent note/attachment/account deletion.

## 3. Relationships

- `auth.users 1 — 1 profiles`
- `auth.users 1 — many notes`
- `auth.users 1 — many tags`
- `notes many — many tags` through `note_tags`
- `notes 1 — many note_attachments`
- `auth.users 1 — many note_attachments`
- `storage_cleanup_jobs` references the owner and object metadata needed for cleanup.

Use foreign keys and ownership-aware constraints so cross-user note/tag/attachment associations cannot be created.

## 4. RLS and authorization

Enable RLS on all application tables accessible through Supabase APIs, including profiles, notes, tags, note_tags, note_attachments, and any exposed operational tables.

Policies must:
- Allow authenticated users to select only rows where owner ID equals `auth.uid()`.
- Allow insert only when the new owner ID equals `auth.uid()`.
- Allow update only when the existing and resulting owner ID equal `auth.uid()`.
- Allow delete only for rows owned by `auth.uid()`.
- Prevent users from changing ownership fields.
- Ensure `note_tags` associations connect only resources owned by the same authenticated user.
- Ensure attachments can only be associated with notes owned by the same user.
- Keep cleanup-job tables inaccessible to ordinary end users; only a narrowly scoped trusted worker/admin workflow may operate on them.

RLS must be tested using at least two separate test users. Tests must prove that one user cannot read, insert associations to, update, or delete another user's data.

Do not assume RLS works merely because policies exist; verify the actual role/JWT context used by FastAPI.

## 5. Supabase Auth

- Enable email/password.
- Configure email verification.
- Configure Google OAuth credentials and redirect URLs per environment.
- Configure password reset redirects.
- Apply appropriate session/token settings.
- Auth identity is authoritative for user ID and email.
- Profile creation should be handled through a reliable trigger or backend workflow with documented failure handling. Avoid a fragile assumption that an Auth signup and profile insert are one transaction across services.

## 6. Supabase Storage

Use private buckets, with a proposed separation:
- `note-attachments`
- `profile-avatars`

Object paths must be user-scoped and non-guessable, for example:
- `{user_id}/{attachment_uuid}/{safe_filename}`
- `{user_id}/{avatar_uuid}/{safe_filename}`

Requirements:
- No public bucket for private user files.
- Storage policies must verify authenticated owner path and/or corresponding metadata ownership.
- Backend issues short-lived signed URLs only after authorization, if signed URLs are selected.
- File size and allowed MIME types must be configured.
- Validate object metadata after upload.
- Avoid using the original filename as the storage key.
- Clean up staged/expired uploads and objects after permanent deletion.

## 7. Manual save and attachment lifecycle

The user explicitly saves notes. Database records are created/updated only after the corresponding Save API request.

Suggested attachment lifecycle:
1. Backend creates a staged attachment record and authorized upload intent.
2. Browser uploads bytes to a private object path using the authorized flow.
3. Backend verifies object existence, size/type constraints, and ownership; status becomes `staged`.
4. User selects Save; backend transaction writes note data and associates valid staged attachment records with that note.
5. Status becomes `attached`.
6. If draft is abandoned or upload fails, a cleanup job removes expired staged records/objects.
7. If note is permanently deleted, a database transaction deletes note/tag/attachment metadata as appropriate and inserts cleanup jobs for object storage.
8. A worker processes cleanup jobs with retries and idempotency.

PostgreSQL and Storage do not share a distributed transaction. The system must make eventual cleanup reliable and observable.

## 8. Permanent deletion

- No Trash table or soft-delete column in the MVP.
- Note deletion is a hard delete of the note record and relational associations.
- Enqueue object deletion before or as part of the same database transaction that removes attachment metadata, preserving the object path in the cleanup job.
- Cleanup worker deletes only the exact object path recorded for the authorized owner.
- Repeated cleanup attempts must be safe.
- Define retention/backup behavior separately: hard deletion from the live database does not necessarily mean immediate erasure from provider backups.

## 9. Search

- Search title and content.
- Store normalized plain text extracted from rich-text JSON in `content_text`.
- Use PostgreSQL full-text search with a `tsvector`/GIN index or another documented indexed strategy.
- Choose language configuration appropriate to initial supported languages; do not assume English-only if Arabic notes are expected.
- Search queries must always be scoped by owner and optionally tag.
- Do not expose raw rich-text JSON to a search index unnecessarily.

## 10. Indexes and constraints

Initial index candidates:
- `notes(user_id, is_pinned, updated_at DESC)`
- `notes(user_id, created_at DESC)`
- `notes(user_id, title)` or an appropriate title-search index
- GIN index on search vector/content search representation
- `tags(user_id, normalized_name)` unique
- `note_tags(tag_id, note_id)`
- `note_attachments(user_id, status, expires_at)`
- `note_attachments(note_id)`
- `storage_cleanup_jobs(status, next_attempt_at)`

Final index selection must be justified by query patterns and validated with query plans. Avoid redundant indexes.

## 11. Migrations and environments

- Store migrations in one canonical directory: `supabase/migrations/`.
- Use sequential, descriptive migration filenames.
- Migrations must be deterministic and safe to apply to a clean environment.
- Include RLS enablement and policies in migrations.
- Do not modify already-applied production migrations; add a new corrective migration.
- Maintain safe seed data for local development only.
- Never seed real user data or secrets.
- Test migrations against a disposable/test Supabase project before production.

## 12. Vault and secrets

- Supabase Vault is for encrypted secrets that need database-managed retrieval/use.
- Runtime credentials such as database passwords, Supabase service-role keys, OAuth client secrets, and signing secrets belong in the hosting provider's secret manager/environment configuration.
- Never expose Vault values through frontend APIs.
- Access to Vault must be narrowly restricted and audited.
- Do not store ordinary user note content or file data in Vault.

## 13. Backup and recovery

- Confirm Supabase project backup/point-in-time recovery capabilities and plan limits before production.
- Document recovery point and recovery time objectives when operational requirements are known.
- Test restoring a non-production environment.
- Understand that object storage recovery/retention may differ from PostgreSQL backup behavior.

## 14. Database acceptance criteria

- Migrations create all required tables, constraints, indexes, and policies from a clean database.
- RLS is enabled and tested for every user-owned table.
- Cross-user access and cross-owner associations are denied.
- Note content JSON and searchable text remain consistent.
- Manual save and optimistic concurrency are supported by schema.
- Permanent deletion queues attachment cleanup reliably.
- Staged upload cleanup is retryable and idempotent.
- No private storage object is publicly accessible.
- No privileged credentials are stored in database source files or committed to Git.
