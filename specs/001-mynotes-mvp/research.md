# Research & Decisions: MyNotes MVP

**Feature**: `001-mynotes-mvp` | **Date**: 2026-12-02 | **Plan**: [plan.md](./plan.md)

Inputs: [spec.md](./spec.md) (product), [backend-spec.md](./backend-spec.md) and
[database-spec.md](./database-spec.md) (owner's technical specifications, merged 2026-12-02;
their open choices are resolved here). Every unknown
from the Technical Context is resolved here. Format: Decision / Rationale /
Alternatives considered. Decisions marked **ADR** are also recorded in `docs/adr/`.

---

## R1. Hosting topology and regions

- **Decision**: Supabase project in **eu-west-1 (Ireland)**; FastAPI on **Render, Frankfurt**
  (Docker web service + Render Cron Job); Next.js on **Vercel** with functions pinned to
  `dub1` (Dublin) so server-side auth calls stay near Supabase.
- **Rationale**: Owner chose Render and Ireland. Render has no Irish region; Frankfurt is the
  closest (~20–25 ms RTT to eu-west-1), acceptable for SC-004 (save < 2 s p95). Render Cron Jobs
  give us the background worker without another provider.
- **Alternatives**: Fly.io `lhr`/`ams` (closer, but extra ops for scheduling); Render Oregon/Ohio
  (≥ 80 ms RTT — rejected).

## R2. Backend database access with RLS — **ADR-0001**

- **Decision**: FastAPI talks to Postgres **directly** with SQLAlchemy 2 async **Core** +
  asyncpg through the **Supavisor transaction pooler** (port 6543; IPv4, Render-compatible).
  - Every request that touches user data runs in **one transaction** opened by the
    `user_tx(claims)` dependency, which first executes:
    `select set_config('role', 'authenticated', true), set_config('request.jwt.claims', :claims_json, true)`.
    RLS policies (`user_id = auth.uid()`) therefore evaluate as the verified user.
  - Repositories **also** filter by `user_id` explicitly (defense in depth, Art. IV.3).
  - The web service logs in as a dedicated **`mynotes_api`** role: `NOINHERIT`, no table
    privileges of its own, no `BYPASSRLS`, only membership in `authenticated`. Even a bug that
    skips `user_tx` cannot read data.
  - The **cron job** uses a separate `SERVICE_DATABASE_URL` (owner role, bypasses RLS); that
    engine lives in `app/jobs/` only, and every privileged action writes `app.audit_events`.
  - asyncpg with pooler: `statement_cache_size=0`, unique prepared-statement names, small
    SQLAlchemy pool with `pool_pre_ping`.
  - **Proof before feature work** (backend-spec §3): a Phase 2 spike runs the `user_tx`
    mechanism against a real local Supabase stack and proves that (a) user A cannot see,
    update or delete user B's rows, (b) a query outside `user_tx` sees nothing (`mynotes_api`
    has no grants), and (c) claims don't leak between pooled transactions. These run in a loop
    of interleaved users. Feature phases are blocked until this passes.
  - Owner confirmed this option on 2026-12-02 over the request-scoped Data API client
    (backend-spec §3 option 5).
- **Rationale**: Real transactions are required for version checks and the atomic
  save + attachment commit; full SQL gives trigram search and keyset paging; RLS still runs as
  the user, satisfying Art. IV.3/IV.6. A least-privilege login role turns RLS into a hard
  guarantee rather than a convention.
- **Alternatives**: `supabase-py` via the Data API (PostgREST) with the user's token — simpler,
  but no multi-statement transactions and it requires exposing tables to the Data API, which
  Art. III.3 forbids for the browser. ORM models — rejected as public contracts (Art. VI.2);
  Core + explicit Pydantic schemas keep the boundary clean.

## R3. Keep application tables off the Data API

- **Decision**: All application tables live in a private schema **`app`** that is **not** in
  Supabase's exposed API schemas. `anon` has no grants; `authenticated` gets only needed DML
  grants on `app.*`. `public` stays empty.
- **Rationale**: The browser holds a user JWT and the publishable key; if tables were in an
  exposed schema it could bypass FastAPI. A non-exposed schema enforces Art. III.3 structurally.
- **Alternatives**: Tables in `public` + "don't do that" convention — rejected (not enforceable).

## R4. JWT verification — **ADR-0002**

- **Decision**: Supabase **asymmetric JWT signing keys** (ES256). FastAPI fetches
  `{SUPABASE_URL}/auth/v1/.well-known/jwks.json` with PyJWT `PyJWKClient` (cache TTL 10 min; on
  unknown `kid` force one refetch → supports rotation). Verify signature, `alg` allow-list
  (`ES256`, `RS256`), `iss == {SUPABASE_URL}/auth/v1`, `aud == "authenticated"`, `exp` (30 s leeway),
  required `sub`, `role == "authenticated"`. User id = `sub` only.
  Users with a pending account-deletion request are rejected (`401 ACCOUNT_DELETED`) via a
  60-second in-process cache lookup.
- **Test matrix** (backend-spec §12): valid; expired; not-yet-valid; malformed/garbage; bad
  signature; unknown `kid` (refetch then reject); wrong `iss`; wrong `aud`; `alg: none` and
  HS256 (rejected); missing `sub`; `role` ≠ authenticated; user with a pending deletion. All
  invalid cases → `401 UNAUTHORIZED` with no detail leakage.
- **Rationale**: Art. IV.4. Asymmetric keys avoid sharing a symmetric JWT secret with the API.
- **Alternatives**: Legacy HS256 shared secret — rejected (secret sprawl, no rotation story);
  calling `auth/v1/user` per request — adds latency and an availability dependency.
- **Note**: The hosted project must have JWT signing keys migrated to asymmetric (Dashboard →
  Auth → JWT Keys). Locally, `supabase gen signing-key --algorithm ES256` and
  `[auth] signing_keys_path` in `config.toml`.

## R5. Migrations and database tests

- **Decision**: **Supabase CLI** SQL migrations in `supabase/migrations/`
  (`supabase migration new <name>`, sequential descriptive names such as
  `20261202120000_create_notes.sql`), applied locally with `supabase db reset`. **pgTAP** tests
  in `supabase/tests/` run with `supabase test db`, including two-user cross-user denial cases
  (Art. VII.3, database-spec §4).
  - **Test project** (database-spec §11; owner decision 2026-12-02): a second, free Supabase
    project **`mynotes-test`** (eu-west-1) that holds no real user data.
  - **Promotion workflow** `db-migrate.yml`: (1) `supabase db push` to `mynotes-test`; (2) run
    the pgTAP suite and API integration tests against it; (3) GitHub Environment approval;
    (4) `supabase db push` to production.
  - **Rules**: applied migrations are never edited (fix forward with a new migration), and
    `seed.sql` holds synthetic local data only.
  - The test project is also where restores are rehearsed (R20).
- **Rationale**: Schema, RLS, storage policies, triggers and roles are all SQL; one tool handles
  local stack, diffing and pushing. pgTAP tests RLS exactly as Postgres enforces it.
- **Alternatives**: Alembic — duplicates Supabase's migration history and handles RLS/storage
  policies poorly.

## R6. Rich-text editor and storage format

- **Decision**: **Tiptap 3** (ProseMirror; T056 spike GO, was Tiptap 2 before React 19) with StarterKit (paragraph, heading 1–3, bold, italic,
  bullet/ordered list, list item, blockquote, code, hard break, history) + Underline + Link
  (`autolink`, `openOnClick: false`, `protocols: http, https, mailto`, `rel="noopener noreferrer nofollow"`,
  `target="_blank"`) + custom **`image`** and **`fileAttachment`** nodes (frontend-spec §5) whose
  only attributes are `attachmentId` (+ `alt` for images). They are rendered by resolving a
  60 s signed URL through the API; no URL is ever stored in the document. Content stored as
  ProseMirror JSON in `notes.content jsonb`; editor HTML is never persisted.
  - **Spike first** (frontend-spec §5): before locking the dependency, verify Next.js 15 (React 19; ADR-0005) App
    Router compatibility (client component, no SSR of the editor), the required extensions and
    custom nodes, JSON round-trip identical on reload, paste from Word/Google Docs/web (only
    allow-listed nodes survive), keyboard and screen-reader accessibility (toolbar
    `role="toolbar"`, labelled buttons), RTL/Arabic input, and licensing (MIT core; no Pro
    extensions). If any check fails, compare Lexical before changing the decision.
  - The server also checks that every `attachmentId` in the document appears in the save's
    `attachment_ids` and is owned by the user. Rendering never trusts stored JSON as markup:
    nodes are rendered via the allow-listed schema only, and link hrefs are re-validated on
    render.
  - The server validates JSON against an **allow-list** of node and mark types and attributes,
    rejects unsafe link hrefs, caps serialized size at 1 MB and nesting depth at 20, and
    **derives `content_text`** (plain text, used for search and snippets) itself. Blank =
    `content_text.strip() == ""`.
  - The client mirrors the blank checks for immediate feedback (FR-NOTE-06).
- **Rationale**: FR-EDITOR-01/02, Art. V.4. A server-derived text form can't be spoofed, and the
  allow-list blocks stored-XSS payloads.
- **Alternatives**: Lexical (less mature JSON tooling for Python validation), Markdown storage
  (violates the structured JSONB requirement), Quill delta (weaker schema).

## R7. Save model and optimistic concurrency

- **Decision**:
  - **Everything is saved only on Save** (owner decision 2026-12-02, frontend-spec §6 rule 1):
    title, content, pin state, color, tag set and attachment set form one draft and are sent
    together. `POST /notes` creates; `PATCH /notes/{id}` updates. There are no separate
    pin/color/tag endpoints. Pin, color and tag changes therefore count as edits: they mark the
    editor `dirty`, and on save they bump `version` and `updated_at`. In the notes list, the
    pin indicator is display-only; changing pin/color/tags happens in the editor.
  - `PATCH /notes/{id}` requires `If-Match: "<version>"`; in one transaction the SQL is
    `update … set …, version = version + 1, updated_at = now() where id = :id and user_id = :uid and version = :v returning …`.
    If no row matches: re-select. Missing → `404 NOT_FOUND`; otherwise `409 NOTE_VERSION_CONFLICT`
    with `details.current_version` and `details.current_updated_at`. A missing `If-Match` returns
    `428 PRECONDITION_REQUIRED`. The same transaction replaces `note_tags` with `tag_ids` and
    applies the attachment set.
  - **Conflict path** (frontend-spec §6 rule 6): reload, compare, reapply. The conflict panel
    shows a read-only side-by-side **compare** of the latest server version and the local draft
    (title, pin, color, tags, attachments, and the plain text of the content). The user then
    chooses one of:
    - **Load latest**: replaces the draft after confirmation.
    - **Use my version**: rebases the local draft onto the server's current `version` and
      returns to `dirty`. Nothing is written until the user presses Save again, so overwriting
      is always deliberate.
    - **Copy my text**: copies to the clipboard.
    No automatic merging.
- **Rationale**: FR-NOTE-03/12/13/14, business rules 4–5, Art. I.3, frontend-spec §6/§10. One
  save path keeps "no autosave" literally true and makes every change observable.
- **Trade-off accepted**: pinning or recoloring from another device can cause a conflict; the
  compare/reapply path handles it.
- **Alternatives**:
  - Immediate one-click pin/color/tag actions that don't bump the version (the previous design;
    declined by the owner).
  - `updated_at` comparison (clock-precision issues).
  - Last-write-wins (violates FR-NOTE-12).

## R8. Unsaved-changes guard in the Next.js App Router (15.x since ADR-0005)

- **Decision**: `useUnsavedChangesGuard(isDirty)` combines (a) a `beforeunload` listener for
  reload/close, (b) a capture-phase click interceptor on internal `<a>` elements in the app
  shell, (c) a `guardedRouter` wrapper around `useRouter().push/replace/back` used by all
  in-app navigation, and (d) a `popstate` sentinel for the browser Back button. All of them show
  the shadcn `AlertDialog` "Discard unsaved changes?".
- **Rationale**: App Router has no `routeChangeStart` event (FR-NOTE-05).
- **Alternatives**: Pages Router — rejected (App Router is the 14.x default; mixing complicates
  auth).

## R9. Attachments: upload path, validation, lifecycle — **ADR-0003**

- **Decision**:
  - **Upload through FastAPI**: `POST /api/v1/attachments` (multipart). The server streams the
    body with a hard cap (`ATTACH_MAX_BYTES`, default 10 MiB) and sniffs magic bytes with
    `filetype` (plain-text types: UTF-8 decode check + extension). It requires the sniffed type,
    declared type and extension to agree with the allow-list, and sanitizes the filename
    (basename, NFC, strip control and path characters, ≤ 255 bytes).
  - Sequence: insert `app.note_attachments` row (`staged`, `expires_at = now()+24h`), then upload
    bytes to Storage **with the user's JWT** to bucket `note-attachments` at
    `{user_id}/{attachment_id}/{safe_filename}` (ASCII slug; see data-model Storage). On storage
    failure the row is deleted (the trigger enqueues a cleanup job, which is a no-op if the
    object is absent).
  - Storage RLS: `select/delete` allowed when `(storage.foldername(name))[1] = auth.uid()::text`.
    `insert` additionally requires a matching `app.note_attachments` row in `staged` state, so the
    browser cannot upload unvetted files directly. Buckets also set `file_size_limit` and
    `allowed_mime_types` as a third guard.
  - **Attach on save**: `POST /notes` and `PATCH /notes/{id}` carry `attachment_ids` (the full
    desired set). In the same transaction: each id must be owned and be staged or already
    attached to this note; set `attached` + `note_id`; delete attached attachments of the note
    not in the set; enforce ≤ 20.
  - **Download**: `GET /attachments/{id}/download` checks ownership, then creates a
    **60-second signed URL** via Storage with the user's JWT. Images in the editor use the same
    endpoint, refreshed on demand.
- **Rationale**: Art. IV.7/IV.8, V.8; FR-ATTACH-01..06. Only the server can trustworthily sniff
  file content; 10 MiB through Render is well within limits.
- **Alternatives**: Upload intents + direct-to-Storage upload + `complete` verification
  (proposed in backend-spec §5/§9). Considered and **declined by the owner on 2026-12-02**: it
  briefly stores unvetted bytes and adds a second round trip. Service-role uploads were also
  rejected (violate IV.6). The staged lifecycle, staged-upload expiry, ownership-checked
  short-lived download URLs and path-traversal protections from backend-spec §9 are all kept.
- **Allowed types (default, configurable)**: images `image/jpeg, image/png, image/gif, image/webp`;
  documents `application/pdf, text/plain, text/markdown, text/csv`, OOXML
  `docx/xlsx/pptx` (sniffed as ZIP + extension + `[Content_Types].xml` check). No SVG (script
  risk), no executables or scripts.

## R10. Reliable storage cleanup and background jobs — **ADR-0004**

- **Decision**: An `app.storage_cleanup_jobs` durable outbox (user_id, bucket_id, object_path,
  reason, status, attempt_count, next_attempt_at, last_error_code (a code, never raw error
  text), completed_at; see data-model). Rows are inserted by **triggers** in the same
  transaction that removes the metadata: `AFTER DELETE ON app.note_attachments` (covers note
  deletion cascades, removed attachments, expired staged purges) and
  `AFTER UPDATE OF avatar_path ON app.profiles` (old avatar). Before deleting, the worker
  re-verifies that `object_path` starts with `{user_id}/` and deletes only that exact path. The
  **Render Cron Job** `python -m app.jobs.run` (every 10 min) runs three idempotent steps, each
  under a Postgres advisory lock to prevent overlap:
  1. `purge_expired_staged` — delete staged attachments past `expires_at`.
  2. `drain_cleanup_queue` — batch delete objects (Storage API, service key); a 404 counts as
     success; exponential backoff (1 min → 6 h cap); alert log after 10 attempts.
  3. `advance_account_deletions` — see R11.
  Structured logs + counters per run (processed, failed, oldest pending age) satisfy
  "observable" (Art. V.9). SC-006/SC-007 (≤ 24 h) are met with wide margin.
- **Rationale**: Postgres and Storage are not one transaction (Art. IV.13); trigger-fed queues
  can't be forgotten by application code.
- **Alternatives**: Delete objects inline in the request (lost on crash); pg_cron + pg_net
  (splits logic across SQL and HTTP, harder to test).

## R11. Account deletion workflow

- **Decision**: `DELETE /api/v1/profile` (path per backend-spec §5) with body `{ "confirm": "DELETE" }` (the UI asks
  the user to type it). It inserts `app.account_deletion_requests(user_id, status='requested')`
  idempotently, writes an audit event, and returns `202`. The frontend signs out. From that
  moment the auth dependency rejects the user (R4). The job advances
  `requested → storage_purged → auth_deleted → completed`:
  list and delete all objects under `{user_id}/` in `note-attachments` and `profile-avatars`; then call
  `DELETE /auth/v1/admin/users/{uid}` (secret key on Render only). App rows are removed by
  `ON DELETE CASCADE` from `auth.users`. Each step is idempotent and retried with backoff; the
  request row (user id + timestamps only, no PII) remains for audit.
- **Rationale**: Art. IV.12, FR-PROFILE-06; completes ≤ 24 h.
- **Alternatives**: Synchronous deletion in the request (not retryable).

## R12. Search, sort, pagination

- **Decision**: `pg_trgm` GIN indexes on `title` and `content_text`; query
  `(title ilike :p or content_text ilike :p)` with `%`, `_`, `\` escaped (literal special
  characters). Sorts: `updated_at` (default desc), `created_at`, `title` (via `title_sort`, a
  generated column `lower(title)`), asc/desc. Ordering is always
  `is_pinned desc, <sort> <dir>, id <dir>`. Keyset pagination with an opaque base64url cursor;
  `limit` default 30, max 100. Composite indexes `(user_id, is_pinned, updated_at desc, id)`
  etc. (data-model "Indexes"). The search always applies `user_id = :uid` and the optional tag
  filter in the same query.
- **Languages** (database-spec §9; owner decision 2026-12-02): notes may be in **Arabic or
  mixed Arabic/English**, with **plain matching**. Text is stored and matched as typed, with no
  diacritic (tashkeel) or letter-form normalization. `ILIKE` is case-insensitive for Latin
  scripts; Arabic has no case. Substring matching works the same for any script. Raw rich-text
  JSON is never searched; only `title` and the derived `content_text` are.
  - **Index caveat**: `pg_trgm` only builds trigrams from characters the database locale
    classifies as alphanumeric. If the Supabase database's `LC_CTYPE` doesn't classify Arabic
    letters that way, the GIN index can't narrow Arabic queries. Results are still correct
    (ILIKE rechecks), but the plan falls back to scanning the user's notes, which the
    `user_id`-prefixed index keeps cheap at about 1,000 notes per user.
  - **Verification**: the Phase 2 RLS spike also runs `show lc_ctype`,
    `select show_trgm('مرحبا بالعالم')` and an `EXPLAIN` on an Arabic query against the local
    and test projects, and records the result in this section.
    - *Local stack, 2026-12-02 (T031)*: Postgres 17, database ctype `en_US.UTF-8`, locale
      provider ICU (`i`). `show_trgm('مرحبا بالعالم')` returns **14 trigrams** (hashed, because
      they are multibyte), so Arabic letters count as alphanumeric and the GIN index can narrow
      Arabic queries. On PG 16+ `show lc_ctype` no longer exists; the value is read from
      `pg_database.datctype`. Still to do: the `EXPLAIN` on an Arabic query (T084, once the notes
      table exists) and the same check on `mynotes-test` (T145).
  - **Arabic test cases** (required): Arabic-only, mixed-script, and Arabic-with-diacritics
    content. The expected results reflect plain matching: a query without tashkeel does
    **not** match text written with it.
- **Rationale**: FR-SEARCH-01, FR-SORT-01..03, FR-PIN-01, FR-LIST-01, SC-005 (1,000 notes/user
  is trivial with an owner-prefixed index).
- **Alternatives**: `tsvector` full-text search, as suggested in database-spec §9. Rejected
  because the `english` config stems English but mangles or skips Arabic, `arabic` config
  isn't available in Postgres's default dictionaries, and `simple` can't match fragments
  (`prefix:*` only), which the product spec requires. Also rejected: Arabic normalization
  (declined by the owner) and offset pagination (unstable while editing).

## R13. Frontend auth and session handling

- **Decision**: `@supabase/ssr` with cookie sessions. `middleware.ts` refreshes the session and
  redirects unauthenticated users from `/app/**` routes to `/login?next=…` (routes in R21). Google OAuth and email
  links use the PKCE flow via `/auth/callback` (`exchangeCodeForSession`). The API client gets
  the access token from the browser Supabase client and sends `Authorization: Bearer`. On `401`
  it refreshes once and retries; if that fails it shows the **"Session expired"** dialog with
  inline re-login, **without unmounting the editor** (unsaved content is kept in memory only —
  never written to browser storage).
- **Rationale**: FR-AUTH-01..08, UX "authentication expired", Art. III.1.
- **Alternatives**: NextAuth (duplicates Supabase Auth — rejected by Art. II.4).

## R14. Errors, logging, observability, security headers

- **Decision**:
  - Errors use the owner-specified envelope (backend-spec §4), `application/json`:
    `{"error": {"code", "message", "details", "request_id"}}`. Codes: `VALIDATION_ERROR` 422
    (`details.fields`), `UNAUTHORIZED` 401, `ACCOUNT_DELETED` 401, `NOT_FOUND` 404 (also for
    other users' resources — no existence leak), `NOTE_VERSION_CONFLICT` 409
    (`details.current_version`, `details.current_updated_at`), `DUPLICATE_TAG` 409,
    `ATTACHMENT_LIMIT` 409, `ATTACHMENT_NOT_PENDING` 409, `PRECONDITION_REQUIRED` 428,
    `PAYLOAD_TOO_LARGE` 413, `UNSUPPORTED_MEDIA_TYPE` 415, `RATE_LIMITED` 429
    (`details.retry_after_seconds`), `SERVICE_UNAVAILABLE` 503, `INTERNAL_ERROR` 500. FastAPI's
    default `HTTPException` and `RequestValidationError` responses are overridden so every error
    uses this envelope. Never include stack traces, SQL, secrets or other users' data.
  - *Superseded*: the earlier RFC 9457 problem+json choice was replaced on 2026-12-02 by the
    owner's backend spec.
  - `X-Request-ID` is accepted or generated and echoed. structlog JSON with request id, route,
    status and latency. A redaction processor drops `authorization`, `cookie`, `password`,
    `token`, `content*`, `title`. Bodies are never logged.
  - API middleware: CORS allowlist (`CORS_ORIGINS`), `Strict-Transport-Security`,
    `X-Content-Type-Options`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` on
    `/api/v1/*`, JSON body cap 2 MiB.
  - Web: CSP via `next.config` headers (default-src 'self'; connect-src API + Supabase;
    img-src 'self' blob: data: Supabase storage; frame-ancestors 'none').
- **Rationale**: Art. IV.10/IV.11, VI.3/VI.7.

## R15. Rate limiting

- **Decision**: Sign-in, sign-up, OTP and password-reset limits are enforced by **Supabase Auth**
  (`[auth.rate_limit]` in `config.toml`, mirrored in the dashboard) plus optional CAPTCHA
  (hCaptcha/Turnstile) if abuse appears. In the API, **slowapi** keyed on user id (IP fallback):
  uploads 30/min, writes 120/min, account deletion 3/hour, reads 600/min. In-memory storage
  suits the single Render instance; switch to Redis if scaled out.
- **Rationale**: FR-SEC-06, Art. IV.10.

## R16. Theme, responsiveness, accessibility

- **Decision**: `next-themes` (`attribute="class"`, `defaultTheme="system"`, stored in
  localStorage — a per-device convenience). Tailwind breakpoints: mobile < 768 (list and editor
  as separate screens), tablet 768–1279 (collapsible list), desktop ≥ 1280 (sidebar + list +
  editor). shadcn/Radix primitives for accessible dialogs and menus. 8 note colors defined as
  CSS tokens with light/dark variants meeting WCAG AA contrast. Playwright + axe at 375/820/1440
  widths in both themes (SC-008).
- **Rationale**: FR-UI-01..04, Art. I.7.

## R17. Tooling, versions, CI

- **Decision**:
  - Python 3.12 + `uv` (lockfile committed); `ruff` (lint + format), `mypy --strict`.
  - Node 26 LTS + pnpm 12 workspace; `next@14.2.x` pinned; TS `strict` +
    `noUncheckedIndexedAccess`; ESLint (next/core-web-vitals) + Prettier.
  - **CI (GitHub Actions)**: `api` (ruff, mypy, pytest unit), `web` (lint, tsc, vitest, build),
    `db` (`supabase start` → `supabase test db` → API integration tests against the local
    stack), `e2e` (Playwright against the local stack + `next start` + uvicorn), `audit`
    (`pip-audit`, `pnpm audit --prod` fails on high/critical).
  - **db-migrate.yml**: manual dispatch with a GitHub Environment approval, `supabase db push`
    (Art. IX.5).
  - Dependabot weekly (Art. VI.9).
  - **OpenAPI**: FastAPI's generated `/openapi.json` is the runtime source for frontend
    integration (backend-spec §4). The frontend generates TypeScript types from it with
    `openapi-typescript`. `contracts/openapi.yaml` stays the reviewed design contract, and a
    contract test fails CI if paths, methods, schemas, status codes or error codes diverge.
- **Rationale**: Art. VI.5/VI.9/VI.10, VII, IX.

## R18. Environments and secrets

- **Decision**: Environments are local (Supabase CLI stack) and production (staging is added
  when needed, Art. IX.4).
  - **Render**: `DATABASE_URL` (mynotes_api via pooler), `SERVICE_DATABASE_URL` (cron only),
    `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` (cron only), `CORS_ORIGINS`,
    limits.
  - **Vercel**: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`,
    `NEXT_PUBLIC_API_BASE_URL`.
  - **GitHub** (separate GitHub Environments `test` and `production`, the latter requiring
    approval): `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD`, `SUPABASE_PROJECT_REF`, one
    set per environment.
  - `.env.example` per app lists names and placeholders only. Settings are validated at startup
    via pydantic-settings (the process fails fast on missing values). The web service refuses to
    start if `SUPABASE_SECRET_KEY` is present (it belongs to the cron job only).
- **Rationale**: Art. II.6, IV.5, IV.14, VI.6. Supabase Vault is not needed for the MVP.

## R19. Resilience: health, readiness, timeouts, retries, outages (backend-spec §11)

- **Decision**:
  - **Endpoints**: `GET /api/v1/health` is liveness only (process up, no dependencies).
    `GET /api/v1/ready` checks the DB (`select 1`, 2 s) and the JWKS cache (fetchable or warm)
    and returns `503 SERVICE_UNAVAILABLE` if either fails. Neither reveals versions, hosts or
    secrets. Render's health check uses `/ready`.
  - **Timeouts** on every external call:
    - DB connect 5 s and statement timeout 10 s (`statement_timeout` set in `user_tx`);
    - httpx to Storage and Auth: connect 3 s, read 15 s (uploads 60 s);
    - JWKS fetch 3 s.
  - **Retries**: bounded retries (max 3, exponential backoff with jitter) only for idempotent
    operations: JWKS fetch, signed-URL creation, storage GET/DELETE, `select`s on connection
    errors. Uploads and note writes are **never** retried automatically by the server; the
    client gets an error and the user decides (Retry button).
  - **Supabase outage**: DB or Storage connection errors and timeouts map to
    `503 SERVICE_UNAVAILABLE`, with `Retry-After` where known. The web app shows the
    "network/service failure" state (ui-states #18) and keeps unsaved editor content.
  - **Jobs**: per-run timeouts, advisory locks, backoff (R10). After 10 failed attempts the
    item is logged at `error` level with a stable `alert=true` field, so Render log alerts can
    page.
- **Rationale**: backend-spec §11, Art. VI.6–7; prevents duplicate writes from blind retries.
- **Alternatives**: A retry middleware for all requests (unsafe for non-idempotent writes).

## R20. Backup and recovery (database-spec §13)

- **Decision**:
  - **Before production**: confirm the Supabase plan's daily backups and point-in-time recovery
    (PITR) availability and retention, then record them in the README operations section.
    PITR is a paid add-on; whether to buy it is the owner's call.
  - **Recovery targets**: RPO and RTO are `TODO(owner)` until there are operational
    requirements. Interim targets: RPO ≤ 24 h (daily backup), RTO ≤ 4 h.
  - **Restore rehearsal**: restore a backup into `mynotes-test`, run the pgTAP suite and smoke
    tests, and record the duration. Repeat after major schema changes.
  - **Storage**: Storage objects are **not** covered by database backups or PITR. Documented
    consequences: a database restore can reference objects that were deleted since (downloads
    return `NOT_FOUND`, and the UI shows the file as unavailable). Objects deleted by cleanup
    can't be recovered.
  - **Privacy note** (Settings and README): permanent deletion removes data from the live
    system immediately (objects within 24 h). Provider backups expire on their retention
    schedule.
- **Rationale**: database-spec §8, §13; Art. IX.6.

## R21. Frontend structure, state and UX (frontend-spec, merged 2026-12-02)

- **Routes** (frontend-spec §3; `frontend/app/`):

  | Route | Access | Purpose |
  |---|---|---|
  | `/` | any | redirect: signed in → `/app`, otherwise → `/login` |
  | `/login`, `/signup` | public; signed-in users → `/app` | email/password + "Continue with Google" |
  | `/auth/callback` | public | PKCE code exchange (OAuth, email verification, reset links) |
  | `/auth/verify` | public | "check your email" / verification result, resend link |
  | `/auth/forgot-password`, `/auth/reset-password` | public | password reset request and completion |
  | `/app` | protected | workspace: sidebar + list (+ editor pane on desktop) |
  | `/app/notes/new` | protected | new unsaved draft (no server row until Save) |
  | `/app/notes/[noteId]` | protected | edit an owned note (foreign/missing id → "Note not found") |
  | `/app/profile` | protected | profile, avatar, email, theme, account deletion |

  Tag management (create, rename, delete) is a sidebar panel; there is no separate tags page.
  List state (`tag`, `sort`, `order`, `view=pinned`) lives in the URL query, so it survives
  navigation and reloads. The search text (`q`) does not: it stays in the search box and is
  remembered for the tab while the user moves around the app, but a reload or a shared link
  starts without it. *Amended 2026-12-05 by the owner after the US3 review: keeping typed text
  in the URL raced with navigation in ten review rounds (docs/reports/review-us3.md).*
- **Layout**: desktop ≥ 1280 px uses a three-pane layout (sidebar | list | editor). Tablet
  768–1279 px collapses the sidebar into a drawer (list | editor). Mobile < 768 px is a single
  column: the list and `/app/notes/[noteId]` are separate screens with a back button. Touch
  targets are at least 44 px, with no horizontal overflow. The visual language is calm and
  minimal, using neutral surfaces and generous spacing ("inspired by the simplicity of Apple
  Notes"); no proprietary assets, icons or fonts are copied (lucide icons, system font
  stack). Modal dialogs are limited to destructive or blocking decisions: delete, discard
  unsaved changes, conflict, session expired, account deletion. Everything else uses inline
  feedback and toasts.
- **Editor state machine** (frontend-spec §6; names adopted): `clean`, `dirty`, `saving`,
  `saved`, `error`, `conflict`. `saved` returns to `dirty` on the next edit and is shown as
  "Saved · <time>". Two additional conditions overlay these states: `sessionExpired` (any
  state) and `deletedElsewhere` (on `404` during a save; content kept for copying). Save is
  enabled only in `dirty` or `error` with a client-valid draft. The draft (title, content,
  pin, color, tags, attachments) is kept separate from the last persisted server record. Dirty
  means the draft differs from that baseline, so undoing all changes returns to `clean`.
- **No browser-local draft recovery** in the MVP (frontend-spec §6 rule 3 allows proposing one
  separately; not proposed). Drafts live in memory only.
- **Attachments in drafts**: an upload sends the file to `POST /attachments`, which returns a
  staged id that the draft keeps. A failed note save keeps the staged ids, so Retry
  re-associates them without uploading again (frontend-spec §6). Client-side size and type
  pre-checks give fast feedback; the server remains authoritative. The UI shows the file name,
  size, progress and failure state.
- **Data layer**: TanStack Query is the server cache, with explicit invalidation of `notes`
  and `tags` queries after successful mutations. Local component state holds drafts. A small
  React context holds session and workspace UI state, and next-themes holds the theme. No
  global state library.
  - The typed API client (`frontend/lib/api/`) builds its base URL from zod-validated
    `NEXT_PUBLIC_API_BASE_URL`, attaches the Bearer token, and supports `AbortController`
    cancellation (searches in flight are aborted when the query changes).
  - It maps errors from the envelope as follows:
    - `401` → refresh once, then the session-expired state;
    - `403`/`404` → not found;
    - `409` → conflict, or the message for tag/attachment errors;
    - `413`/`415`/`422` → inline validation;
    - `429` → toast with the retry-after time;
    - `5xx`/network → service-failure state.
- **Search**: debounced 300 ms; results always come from the API; the list loads incrementally
  with "Load more"/infinite scroll via `next_cursor`.
- **Performance**: the editor is loaded with `next/dynamic` (`ssr: false`) only on note routes;
  `next/image` is not used for signed URLs (they are short-lived); images inside notes are
  lazy-loaded; route-level code splitting is used.
- **Testing additions**: Google OAuth E2E runs only where the test environment permits
  (otherwise it is covered by a callback-route unit test with a mocked exchange). There are
  also E2E tests for color and pin changes through Save, conflict compare/reapply, the mobile
  layout, and keyboard-only critical paths.
- **Rationale**: frontend-spec §2–§13; FR-UI-01..04; Art. I.3, I.7, III.1, III.7.
