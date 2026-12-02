# MyNotes — Backend Specification (source document)

> **Incorporated into `specs/001-mynotes-mvp` on 2026-12-02.** The original text is preserved
> below unchanged. The binding design lives in [plan.md](./plan.md),
> [research.md](./research.md), [data-model.md](./data-model.md) and
> [contracts/openapi.yaml](./contracts/openapi.yaml). Where this document left a choice open
> or differed from the plan, the project owner resolved it as follows:
>
> | Topic | Resolution | Recorded in |
> |---|---|---|
> | Spec layout (`001-product`, `004-database` references) | Merged into the single feature `specs/001-mynotes-mvp`; references map to `spec.md` (product) and `data-model.md` (database) | this note |
> | Data access strategy (§3) | **Direct Postgres with per-transaction RLS context** (option 5 of §3), least-privilege login role, tables hidden from the Data API. Must be proven against a real Supabase stack before feature work (task in P0). | research R2, ADR-0001 |
> | Attachments (§5, §9) | **Upload through the API** with server-side content sniffing (not upload intents). `pending → committed` lifecycle; `download` returns a 60 s signed URL. | research R9, ADR-0003 |
> | Error shape (§4) | **Adopted as written**: `{"error": {code, message, details, request_id}}`, UPPER_SNAKE codes | research R14, openapi.yaml |
> | Endpoint paths (§5) | **Adopted**: `/profile`, `DELETE /profile` (account deletion), `/attachments/{id}/download`; plus `PUT/DELETE /profile/avatar` | openapi.yaml |
> | Pin state / note-tag assignment (§5) | **Part of the note PATCH contract**: pin, color and `tag_ids` are saved only with the note via `POST /notes` / `PATCH /notes/{id}` (owner decision 2026-12-02 while merging frontend-spec; supersedes an interim design with separate attribute endpoints) | research R7 |
> | Module structure (§2) | Folder name `backend/` adopted; single layout `modules/<name>/{router,schemas,service,repo}.py` + `integrations/supabase/` (no duplicate top-level `schemas/`/`services/`) | plan.md |
> | Migrations home (§2) | `supabase/migrations/` only | research R5 |
> | Search (§7) | Indexed trigram substring search (an "equivalent indexed strategy"); matches word fragments as required by the product spec | research R12 |
> | OpenAPI source (§4) | FastAPI-generated OpenAPI is the runtime source for frontend types; `contracts/openapi.yaml` is the design contract, kept identical by a contract test | research R17 |
> | Reliability (§11), testing (§12) | Adopted in full: readiness endpoint, timeouts, bounded retries, 503 on Supabase outage, auth token test matrix, deletion partial-failure tests | research R19, plan.md phases |
> | `api-contracts.md` reference | = `contracts/openapi.yaml` | — |
> | Review wording (§13) | "Claude review" = the separate Claude Code review pass (constitution v2.0.0) | constitution |

---

**Version:** 1.0.0
**Status:** Draft technical specification based on approved product requirements
**Stack:** Python, FastAPI, Pydantic, Supabase services
**Depends on:** `specs/001-product/spec.md`, `specs/004-database/spec.md`

## 1. Purpose and scope

FastAPI is the application backend and sole public interface for notes, tags, profile, and attachment metadata operations. It owns business rules, validation, authorization, orchestration, and API contracts.

The backend is a modular monolith, not a collection of microservices.

## 2. Proposed module structure

```text
backend/
├── app/
│   ├── main.py
│   ├── api/v1/
│   │   ├── router.py
│   │   └── endpoints/
│   ├── core/
│   │   ├── config.py
│   │   ├── security.py
│   │   ├── logging.py
│   │   └── exceptions.py
│   ├── modules/
│   │   ├── profiles/
│   │   ├── notes/
│   │   ├── tags/
│   │   └── attachments/
│   ├── integrations/
│   │   └── supabase/
│   ├── schemas/
│   └── services/
├── tests/
├── migrations/          # If backend-managed migrations are selected
└── pyproject.toml
```

Database migrations should have one authoritative home. Prefer `supabase/migrations/` at the monorepo root; do not maintain duplicate migration histories.

## 3. Authentication and authorization

- Accept Supabase Auth access tokens as Bearer tokens.
- Verify JWT signature using the configured Supabase signing-key/JWKS mechanism; support key rotation.
- Validate issuer, expiry, and relevant claims/audience according to the Supabase project configuration.
- Derive `user_id` exclusively from verified token claims.
- Never authorize based on a request-body or query-string `user_id`.
- Reject invalid, expired, malformed, or unsupported tokens.
- Use a shared authentication dependency to provide an immutable authenticated-user context.
- Apply authorization checks to every user-owned resource.
- Do not log tokens or sensitive claims.

### Data access strategy

Preferred initial strategy:
1. FastAPI verifies the token.
2. For user-scoped Supabase Data API operations, create a request-scoped Supabase client carrying the user's access token so PostgreSQL RLS evaluates the user context.
3. Do not reuse a user-authenticated client across requests/users.
4. Use service-role credentials only for narrowly scoped administrative operations that cannot safely use the user context (for example, controlled account deletion orchestration). These operations require explicit ownership checks, least privilege, and audit logging.
5. If direct PostgreSQL access is chosen instead, the implementation must demonstrate how authenticated role and JWT claims are safely established per transaction so RLS applies. A generic privileged database connection that bypasses RLS is not acceptable as the default.

The exact client/driver and connection strategy must be validated in the technical plan and tested against the real Supabase RLS behavior before feature implementation.

## 4. API conventions

- Base path: `/api/v1`.
- JSON request/response bodies except file upload/download flows.
- UUID resource identifiers.
- UTC ISO-8601 timestamps.
- Explicit Pydantic request and response schemas.
- Pagination with bounded `limit` and cursor or offset strategy documented consistently.
- OpenAPI is generated from FastAPI and treated as the API source for frontend integration.

### Standard error shape

```json
{
  "error": {
    "code": "NOTE_VERSION_CONFLICT",
    "message": "The note has changed since it was loaded.",
    "details": {},
    "request_id": "correlation-id"
  }
}
```

Do not return stack traces, SQL details, secrets, or other users' data.

## 5. Proposed endpoints

### Profile
- `GET /api/v1/profile`
- `PATCH /api/v1/profile`
- `DELETE /api/v1/profile` — authenticated, confirmed account deletion workflow.

### Notes
- `POST /api/v1/notes`
- `GET /api/v1/notes`
- `GET /api/v1/notes/{note_id}`
- `PATCH /api/v1/notes/{note_id}`
- `DELETE /api/v1/notes/{note_id}` — permanent deletion after frontend confirmation.
- Pin state may be part of the note PATCH contract or a dedicated action endpoint; choose one consistent approach in the API contract.

### Tags
- `POST /api/v1/tags`
- `GET /api/v1/tags`
- `PATCH /api/v1/tags/{tag_id}`
- `DELETE /api/v1/tags/{tag_id}`
- Note-tag assignment may be part of note update or explicit association endpoints. Document the selected contract.

### Attachments
- `POST /api/v1/attachments/upload-intents` — authorize and create a staged upload intent.
- `POST /api/v1/attachments/{attachment_id}/complete` — verify uploaded object and mark staged.
- `GET /api/v1/attachments/{attachment_id}/download` — authorize and return stream or short-lived signed URL.
- `DELETE /api/v1/attachments/{attachment_id}` — remove an owned unattached/staged attachment or detach according to documented rules.

Exact request/response schemas, status codes, and idempotency behavior belong in `api-contracts.md`.

## 6. Notes business logic

### Create
- Derive owner from authenticated context.
- Validate title and content are meaningful after normalization.
- Validate structured editor JSON against supported document constraints.
- Validate referenced staged attachments belong to the same user.
- Persist only when explicit create/save request is received.
- Return created note and server version.

### Read/list
- Scope every query to authenticated owner.
- Support search across title and normalized text content.
- Support tag filter, pinned grouping, sort field/direction, and pagination.
- Validate sort fields against an allowlist; never interpolate arbitrary SQL identifiers.

### Update
- Verify ownership.
- Validate all mutable fields.
- Require a version/ETag or equivalent expected-version value.
- Reject stale updates with HTTP 409 and a stable error code.
- Update `updated_at` and version atomically.
- No autosave/background persistence.

### Permanent delete
- Verify ownership and explicit delete request.
- Delete relational associations and note metadata in a transaction.
- Enqueue storage object cleanup in a durable, retryable mechanism (outbox/job table or equivalent).
- Return success only when the database deletion is committed; communicate that object cleanup may complete asynchronously.
- Cleanup worker must be idempotent and must not delete objects belonging to another user.

## 7. Search and sorting

- Search title and normalized plain text derived from rich-text content.
- Use PostgreSQL full-text search or an equivalent indexed strategy; final language/configuration choice belongs in database plan.
- Escape/parameterize user search input.
- Allowlist sort keys: `created_at`, `updated_at`, `title`.
- Allow only `asc` or `desc`.
- Apply user ownership and optional tag filters before returning results.
- Use bounded pagination and stable secondary ordering.

## 8. Tags and profiles

- Tags are owned by a user and unique according to a documented case-normalization rule within that user.
- Prevent attaching a tag to another user's note.
- Profile updates must validate display name and avatar metadata.
- Email identity is managed by Supabase Auth; do not treat a profile-table email copy as authoritative unless synchronization is explicitly designed.

## 9. Attachment handling

- Use private buckets and user-scoped object paths.
- Create upload intents only after validating user, allowed file type, and size.
- Verify the uploaded object exists and matches expected constraints before association.
- Avoid trusting client filename, MIME type, or object path.
- Issue short-lived download URLs only after checking attachment ownership.
- Prevent path traversal and cross-user object references.
- Ensure staged uploads expire and are cleaned up.
- Define deletion behavior for attachments when a note is permanently deleted.

## 10. Account deletion

Account deletion spans PostgreSQL, Storage, and Supabase Auth and cannot be one atomic transaction. Implement a retryable workflow:
1. Authenticate and require explicit confirmation.
2. Mark deletion workflow pending and prevent further normal access.
3. Remove user-owned records and storage objects using an auditable, idempotent process.
4. Delete the Supabase Auth identity using a narrowly scoped admin capability.
5. Record completion without retaining unnecessary personal data.
6. Provide operational retry/alerting for partial failure.

Exact ordering and recovery behavior must be finalized in the implementation plan.

## 11. Reliability, observability, and operations

- Centralized exception handlers and consistent error response.
- Structured logs with request/correlation ID.
- No note content, passwords, tokens, or file contents in logs.
- Health/readiness endpoints that reveal no secrets.
- Timeouts for external calls.
- Bounded retries with backoff for transient failures; do not retry non-idempotent operations blindly.
- Rate limits for sensitive routes and upload initiation.
- Configuration validation at startup.
- Graceful handling of Supabase outages and network errors.

## 12. Testing

- Unit tests for services and validators.
- API tests for all endpoints and status codes.
- Auth tests for valid, expired, malformed, and wrong-issuer tokens.
- Cross-user tests for notes, tags, profile, and attachments.
- RLS integration tests against a Supabase test project or equivalent verified environment.
- Concurrency tests for stale note versions.
- Attachment staging, failure, expiry, cleanup, and deletion tests.
- Account deletion partial-failure/retry tests.
- Search, pagination, sort, and tag-filter tests.

## 13. Backend acceptance criteria

- Every protected endpoint requires verified authentication.
- User identity is never trusted from client-supplied IDs.
- No cross-user data access is possible.
- Manual-save API semantics and version conflict behavior are implemented.
- Search/sort/pagination are bounded and safe.
- Permanent deletion and attachment cleanup are reliable and idempotent.
- OpenAPI matches the documented contracts.
- Tests, linting, and type checks pass.
- No unresolved blocking/major Claude review findings.
