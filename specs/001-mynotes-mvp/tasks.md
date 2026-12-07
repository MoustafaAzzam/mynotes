---
description: "Dependency-ordered task list for the MyNotes MVP"
---

# Tasks: MyNotes MVP — Private Personal Notes

**Input**: Design documents from `specs/001-mynotes-mvp/` — [plan.md](./plan.md),
[spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md),
[contracts/openapi.yaml](./contracts/openapi.yaml), [contracts/ui-states.md](./contracts/ui-states.md),
[quickstart.md](./quickstart.md); owner specs [backend-spec.md](./backend-spec.md),
[database-spec.md](./database-spec.md), [frontend-spec.md](./frontend-spec.md); constitution
v2.0.0 (`.specify/memory/constitution.md`)

**Tests**: REQUIRED. The constitution (Art. VII), backend-spec §12, frontend-spec §13 and
database-spec §4 all mandate automated tests. Within each story, write the tests first; they
must fail before the implementation makes them pass.

**Organization**: Grouped by user story (spec.md US1–US7) so each story can be implemented,
tested and demonstrated on its own.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1…US7 from spec.md (Setup, Foundational and Polish have no story label)
- Field constraints are **not** repeated here; tasks cite `data-model.md` `Entity.field`, which
  is canonical

## Working agreement (constitution v2.0.0, "AI-Assisted Development and Review")

- Before each task: read the constitution, the cited design docs and the files touched.
- After each task: write an **implementation report** (changed files, summary, tests run and
  results, known limitations, deviations) in `docs/reports/<task-id>.md`.
- Each phase ends with a **review task** run as a separate, fresh-context pass (`/code-review`)
  over that phase's diff, checked against the constitution, specs and the Definition of Done.
  Blocking and major findings are fixed and re-reviewed before the next phase starts.
- Never claim a test, build, migration or deploy succeeded without running it and seeing it pass.

## Path conventions

`backend/` (FastAPI), `frontend/` (Next.js 15, ADR-0005), `supabase/` (migrations, pgTAP tests, config),
`docs/` (ADRs, reports), `.github/` (CI), repo root (workspace config, `render.yaml`) — see
plan.md "Project Structure".

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Monorepo skeleton, tooling and CI so every later task has a place to land.

- [X] T001 Verify local prerequisites from quickstart.md §1 (Node 26, pnpm 12, uv, Python 3.12 via `uv python install 3.12`, Docker, Supabase CLI) and record versions in `docs/reports/T001.md`; stop and report if any are missing
- [X] T002 Create the monorepo layout from plan.md (`backend/`, `frontend/`, `supabase/`, `docs/reports/`, `.github/workflows/`) with root `package.json` (scripts: `dev`, `lint`, `test`, `typecheck`) and `pnpm-workspace.yaml` (workspace: `frontend`)
- [X] T003 [P] Initialize the backend project in `backend/pyproject.toml` with uv (Python 3.12; deps fastapi, uvicorn, pydantic, pydantic-settings, sqlalchemy[asyncio], asyncpg, pyjwt[crypto], httpx, filetype, structlog, slowapi; dev deps pytest, pytest-asyncio, ruff, mypy, pip-audit) and commit `backend/uv.lock`
- [X] T004 [P] Configure backend lint/format/type checks in `backend/pyproject.toml` (`ruff` rules incl. bandit `S`, `ruff format`, `mypy --strict` for `app/`)
- [X] T005 [P] Scaffold the Next.js 14.2.x app in `frontend/` (App Router, TypeScript `strict` + `noUncheckedIndexedAccess`, Tailwind, ESLint `next/core-web-vitals`, Prettier), pinning `next@14.2.x` in `frontend/package.json`
- [X] T006 [P] Initialize shadcn/ui in `frontend/components.json` and add base primitives (button, input, label, dialog, alert-dialog, dropdown-menu, popover, toast/sonner, skeleton, badge, sheet) under `frontend/components/ui/`
- [X] T007 [P] Configure Vitest + React Testing Library in `frontend/vitest.config.ts` and `frontend/tests/setup.ts`, and Playwright + `@axe-core/playwright` in `frontend/playwright.config.ts` (projects: 375, 820, 1440 px × light/dark)
- [X] T008 Initialize Supabase locally with `supabase init` → `supabase/config.toml` (project_id `mynotes`; API schemas exposed: `public` only, **not** `app`; email confirmations on; Google provider via env; auth rate limits per research R15; `[db.pooler]` enabled with `pool_mode = "transaction"` so local and CI connections go through the same pooler mode as production (research R2); buckets declared later in US5/US6)
- [X] T009 [P] Generate a local ES256 signing key (`supabase gen signing-key --algorithm ES256`), reference it via `[auth] signing_keys_path` in `supabase/config.toml`, and gitignore the key file (research R4)
- [X] T010 [P] Create `backend/.env.example` and `frontend/.env.example` with names and placeholders only (research R18): `DATABASE_URL`, `SERVICE_DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`, `CORS_ORIGINS`, limits; `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_API_BASE_URL`
- [X] T011 [P] Create CI skeleton `.github/workflows/ci.yml` with jobs `api` (ruff, mypy, pytest unit), `web` (lint, typecheck, vitest, build), `db` (generate a throwaway ES256 key with `supabase gen signing-key --algorithm ES256` into the gitignored path from T009 → supabase start → `supabase test db`; the `e2e` job does the same), `e2e` (placeholder, enabled in US1), `audit` (`pip-audit`, `pnpm audit --prod`, fail on high/critical) per research R17
- [X] T012 [P] Add `.github/dependabot.yml` (pip, npm, github-actions; weekly)
- [X] T013 Write the root `README.md` skeleton (prerequisites, setup, env vars, migrations, tests, run commands, operations section placeholder) per constitution Art. IX.7, linking quickstart.md

**Checkpoint**: `pnpm -C frontend build`, `uv run ruff check`, `uv run mypy app` and `supabase start` all succeed on an empty app.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Database roles/schema, the RLS execution context, JWT verification, error
envelope, logging, health/readiness, and the frontend shell and auth plumbing. **No user-story
work begins until this phase passes, including the RLS spike gate (T031).**

### Database foundation

- [X] T014 Create migration `supabase/migrations/20261202000100_app_schema_and_roles.sql`: extensions `pgcrypto`, `pg_trgm`; schema `app`; `revoke all on schema app from public, anon`; `grant usage on schema app to authenticated`; role `mynotes_api` (`login noinherit`, no password in migration) granted `authenticated`; helper `app.touch_updated_at()` (data-model "Triggers and functions"; research R2, R3)
- [X] T015 Create migration `supabase/migrations/20261202000200_profiles.sql`: table per data-model `profiles.id`, `profiles.display_name`, `profiles.avatar_path`, `profiles.created_at`/`updated_at`; `enable` + `force row level security`; policies and column-level update grants per data-model RLS table; `app.handle_new_user()` trigger on `auth.users` (idempotent, seeds `display_name` from OAuth `full_name`); `touch_updated_at` trigger
- [X] T016 Create migration `supabase/migrations/20261202000300_audit_events.sql`: table per data-model `audit_events.actor`, `audit_events.action`, `audit_events.subject_user_id`, `audit_events.metadata`; RLS insert-only policy per data-model; no update/delete grants
- [X] T017 [P] Create `supabase/seed.sql` (local only): two synthetic users A and B with profiles, plus a local-only `alter role mynotes_api with password` for dev; no real data (database-spec §11)
- [X] T018 [P] Write pgTAP test `supabase/tests/000_roles_grants.test.sql`: `app` not usable by `anon`; `mynotes_api` has no table privileges of its own and cannot `bypassrls`; `profiles` RLS enabled+forced; user B cannot select/update A's profile; `profiles.id` not updatable (data-model RLS table)

### Backend core

- [X] T019 [P] Implement settings in `backend/app/core/config.py` (pydantic-settings; validate required vars at startup; fail fast; refuse to start the web process if `SUPABASE_SECRET_KEY` is set — research R18)
- [X] T020 [P] Implement structured logging in `backend/app/core/logging.py` (structlog JSON, `X-Request-ID` accept/generate/echo, redaction of authorization/cookie/password/token/content*/title keys — research R14; FR-SEC-05)
- [X] T021 [P] Implement the error envelope in `backend/app/core/exceptions.py`: `AppError` hierarchy for every code in `contracts/openapi.yaml#/components/schemas/ErrorEnvelope`, handlers overriding FastAPI `HTTPException` and `RequestValidationError` to `{"error": {code, message, details, request_id}}`, no stack traces or SQL (research R14)
- [X] T022 Implement the DB layer in `backend/app/core/db.py`: async engine for `DATABASE_URL` (asyncpg, `statement_cache_size=0`, unique prepared-statement names, `pool_pre_ping`, connect timeout 5 s); `user_tx(claims)` dependency that opens one transaction and runs `set_config('role','authenticated',true)`, `set_config('request.jwt.claims', :claims, true)`, `set_config('statement_timeout','10s',true)` (research R2, R19)
- [X] T023 [P] Implement the cached JWKS client in `backend/app/integrations/supabase/jwks.py` (PyJWKClient, 10 min cache, one forced refetch on unknown `kid`, 3 s timeout, bounded retry with jitter — research R4, R19)
- [X] T024 Implement token verification and the `CurrentUser` dependency in `backend/app/core/security.py` (alg allow-list ES256/RS256, `iss`, `aud=authenticated`, `exp` 30 s leeway, `sub`, `role=authenticated`; immutable `CurrentUser(id, email, claims)`; reject users with a pending account deletion via a 60 s cache — research R4) — depends on T021, T023
- [X] T025 Add CORS allowlist, security headers (HSTS, nosniff, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` on `/api/v1/*`), JSON body cap 2 MiB and slowapi limiter (keyed by user id, IP fallback; limits per research R15) in `backend/app/core/security.py`
- [X] T026 Implement health and readiness in `backend/app/api/v1/router.py` (`GET /api/v1/health` liveness; `GET /api/v1/ready` DB `select 1` 2 s + JWKS check → 503 `SERVICE_UNAVAILABLE`; no secrets — contracts/openapi.yaml, research R19)
- [X] T027 Create the app factory in `backend/app/main.py` (logging, exception handlers, security middleware, `api/v1` router, OpenAPI metadata) and `backend/api.http` with health/ready samples
- [X] T028 [P] Write unit tests for the JWT test matrix in `backend/tests/unit/test_security_jwt.py` (valid; expired; nbf future; malformed; bad signature; unknown kid → refetch → reject; wrong iss; wrong aud; `alg: none`; HS256; missing sub; role ≠ authenticated; pending-deletion user) — all invalid → 401 `UNAUTHORIZED` (research R4)
- [X] T029 [P] Write unit tests for the error envelope and log redaction in `backend/tests/unit/test_exceptions_logging.py` (every handler returns the envelope with `request_id`; redacted keys never appear in captured logs)
- [X] T030 [P] Write integration tests in `backend/tests/integration/test_health_ready.py` (health 200; ready 200 with local stack; ready 503 when DB unreachable)

### RLS execution-context spike (gate)

- [X] T031 **RLS spike (blocks all user stories)** — `backend/tests/integration/test_rls_spike.py` against the local Supabase stack, connecting as `mynotes_api` **through the local transaction pooler (not the direct port)** and using `user_tx`: (a) user B cannot read/update A's profile; (b) a query **outside** `user_tx` sees nothing; (c) claims never leak across pooled transactions (interleave A/B for 200 iterations with pool size 2 to force connection reuse); (d) record `show lc_ctype`, `select show_trgm('مرحبا بالعالم')` and the result in research.md R12 "Verification"; write findings to `docs/reports/T031.md` (research R2, R12; database-spec §4)

### Frontend foundation

- [X] T032 [P] Implement validated public config in `frontend/lib/config.ts` (zod-parse `NEXT_PUBLIC_*`; build fails on missing values)
- [X] T033 [P] Implement Supabase auth clients in `frontend/lib/supabase/client.ts`, `frontend/lib/supabase/server.ts`, `frontend/lib/supabase/middleware.ts` with `@supabase/ssr` (cookie sessions, PKCE; auth only — never `.from()` table access, per Art. III.3)
- [X] T034 Implement `frontend/middleware.ts`: session refresh on every request; `/app/**` requires a session → redirect `/login?next=…`; `/login` and `/signup` redirect signed-in users to `/app` (research R13, R21)
- [X] T035 [P] Generate API types from the backend OpenAPI into `frontend/lib/api/schema.d.ts` with `openapi-typescript` (script `pnpm gen:api`) — research R17
- [X] T036 Implement the typed API client in `frontend/lib/api/client.ts`: base URL from `lib/config.ts`, Bearer token from the Supabase session, `AbortController` support, envelope parsing into a typed `ApiError`, mapping 401 (refresh once then `sessionExpired`), 403/404, 409, 413/415/422, 429 (`retry_after_seconds`), 5xx/network (research R21) — depends on T033, T035
- [X] T037 [P] Set up providers in `frontend/app/providers.tsx` (TanStack Query client, next-themes `attribute="class"` `defaultTheme="system"`, toaster, session/workspace context in `frontend/lib/session-context.tsx`) and the root `frontend/app/layout.tsx` (system font stack, `lang="en"`, `dir="auto"` support)
- [X] T038 [P] Define design tokens in `frontend/app/globals.css` and `frontend/tailwind.config.ts`: light/dark surfaces, focus ring, and the 8 note colors (`notes.color` tokens in data-model.md) with AA-contrast light/dark variants (research R16)
- [X] T039 [P] Add security headers/CSP in `frontend/next.config.mjs` (default-src 'self'; connect-src API + Supabase; img-src 'self' blob: data: Supabase storage; frame-ancestors 'none' — research R14)
- [X] T040 [P] Write unit tests for the API client in `frontend/tests/lib/api-client.test.ts` (token attached; abort; each status maps to the right `ApiError` kind; 401 triggers exactly one refresh)
- [X] T041 Phase 2 review: run a fresh-context `/code-review` over the Phase 1–2 diff against the constitution (Art. III, IV, VI), research R2–R4, R14, R18, R19; record findings in `docs/reports/review-phase2.md`; resolve and re-review all blocking/major findings

**Checkpoint**: CI green; `/api/v1/ready` 200; pgTAP roles/grants pass; **T031 RLS spike passes** → user stories may start.

---

## Phase 3: User Story 1 — Secure account access (Priority: P1) 🎯 MVP

**Goal**: Register (email/password or Google), verify email, sign in, stay signed in, reset the
password, sign out; private pages and APIs refuse anonymous users.

**Independent Test**: quickstart.md §4 rows "US1 Access", "US1 Reset", "US1 Anonymous API".

### Tests for User Story 1 ⚠️ write first, must fail

- [X] T042 [P] [US1] Playwright journey `frontend/e2e/auth.spec.ts`: signup → `/auth/verify` → verify via Mailpit → login → reload stays signed in → logout → `/app` redirects to `/login`; wrong password shows the generic error; reset-password flow; Google button present (OAuth E2E only if the environment permits — research R21)
- [X] T043 [P] [US1] Component tests `frontend/tests/auth/forms.test.tsx`: login/signup/forgot/reset form validation (email format, password ≥ 8), generic error on failed sign-in, disabled submit while pending, accessible labels and error association
- [X] T044 [P] [US1] Unit test `frontend/tests/auth/callback.test.ts` for `/auth/callback` (successful code exchange redirects to `next`; invalid/expired code → `/auth/verify?error=…` with "request a new link")
- [X] T045 [P] [US1] API test `backend/tests/integration/test_auth_required.py`: every non-health route in `contracts/openapi.yaml` returns 401 `UNAUTHORIZED` without a token (parametrized from the OpenAPI document)

### Implementation for User Story 1

- [X] T046 [P] [US1] Implement `/login` in `frontend/app/(public)/login/page.tsx` (email/password + "Continue with Google", `next` param, generic error copy)
- [X] T047 [P] [US1] Implement `/signup` in `frontend/app/(public)/signup/page.tsx` (email/password, redirect to `/auth/verify`)
- [X] T048 [P] [US1] Implement `frontend/app/auth/callback/route.ts` (PKCE `exchangeCodeForSession`, safe `next` redirect allow-list to same-origin `/app/**`)
- [X] T049 [P] [US1] Implement `frontend/app/auth/verify/page.tsx` (check-your-email, error state, resend link)
- [X] T050 [P] [US1] Implement `frontend/app/auth/forgot-password/page.tsx` and `frontend/app/auth/reset-password/page.tsx`
- [X] T051 [US1] Implement `frontend/app/page.tsx` redirect (`/` → `/app` or `/login`) and the protected shell `frontend/app/app/layout.tsx` (header, sign-out, placeholder workspace) — depends on T034
- [X] T052 [US1] Implement the session-expired overlay in `frontend/components/auth/session-expired-dialog.tsx` (ui-states #17: inline re-login without unmounting the page) and wire it to the API client's `sessionExpired` event
- [X] T053 [US1] Configure auth URLs in `supabase/config.toml` (site URL, redirect allow-list for `/auth/callback` per environment, email templates pointing to `/auth/callback`) and document Google OAuth setup in `README.md`
- [X] T054 [US1] Enable the `e2e` CI job in `.github/workflows/ci.yml` (local stack + `uvicorn` + `next start`, Playwright)
- [X] T055 [US1] US1 review: fresh-context `/code-review` of the US1 diff (Art. III.1, III.4, IV; FR-AUTH-01..08; ui-states #17); report in `docs/reports/review-us1.md`; resolve blocking/major

**Checkpoint**: US1 tests green; quickstart US1 rows pass.

---

## Phase 4: User Story 2 — Write and save notes deliberately (Priority: P1)

**Goal**: Create and edit rich-text notes saved only on explicit Save, with clear
`clean/dirty/saving/saved/error/conflict` states, blank validation, unsaved-changes guard and
conflict compare/reapply.

**Independent Test**: quickstart.md §4 rows "US2 Save", "US2 Blank", "US2 Failed save",
"US2 Conflict", "US2 Isolation".

### Editor spike (gate for the editor dependency)

- [X] T056 [US2] Tiptap spike in `frontend/spikes/tiptap/` per research R6: Next 15 / React 19 client component (ADR-0005) with `ssr:false`, StarterKit+Underline+Link, custom `image`/`fileAttachment` nodes (attachmentId only), JSON round-trip identical, paste from Word/Docs/web keeps only allow-listed nodes, keyboard/screen-reader toolbar, Arabic RTL input, MIT licence check; write the go/no-go in `docs/reports/T056.md` (if no-go: compare Lexical and stop for owner decision)

### Tests for User Story 2 ⚠️ write first, must fail

- [X] T057 [P] [US2] pgTAP `supabase/tests/010_notes.test.sql`: constraints on data-model `notes.title`, `notes.content`, `notes.content_text`, `notes.color`, `notes.version`; `notes.user_id` not updatable; two-user RLS denial for select/insert/update/delete
- [X] T058 [P] [US2] Unit tests `backend/tests/unit/test_richtext.py`: allow-listed nodes/marks pass; unknown node/mark/attribute rejected; `javascript:`/`data:` hrefs rejected; depth > 20 and > 1 MB rejected; `content_text` derivation (incl. Arabic and mixed text); blank detection (whitespace, empty paragraphs/list items) — research R6
- [X] T059 [P] [US2] API tests `backend/tests/integration/test_notes_crud.py`: create (201 + ETag), get, save with `If-Match` (200, version+1, `updated_at` changes), missing `If-Match` → 428, stale → 409 `NOTE_VERSION_CONFLICT` with `details.current_version`, saved note deleted elsewhere → 404, blank title/content → 422 with `details.fields`
- [X] T060 [P] [US2] Isolation tests `backend/tests/integration/test_notes_isolation.py`: user B gets 404 (no content, no existence leak) for get/save/delete of A's note; list never returns A's notes
- [X] T061 [P] [US2] Concurrency test `backend/tests/integration/test_notes_concurrency.py`: two parallel saves with the same version → exactly one 200 and one 409
- [X] T062 [P] [US2] Perf test `backend/tests/integration/test_save_perf.py`: 200 sequential `PATCH /notes/{note_id}` saves of a ~20 KB note for one user; assert p95 server time < 1.5 s (leaves margin for the client round trip within SC-004's 2 s), and in `frontend/e2e/notes-save.spec.ts` assert Save → "Saved" badge < 2 s; record results in `docs/reports/T062.md`
- [X] T063 [P] [US2] Component tests `frontend/tests/editor/note-editor.test.tsx`: state machine per data-model "Note editor" (`clean → dirty → saving → saved`, undo back to `clean`, `error` keeps draft and offers Retry, `conflict` shows compare with Load latest / Use my version / Copy my text, `deletedElsewhere`), Save disabled unless `dirty`/`error` and valid, Ctrl/Cmd+S, blank validation messages (ui-states #4–#10)
- [X] T064 [P] [US2] Hook tests `frontend/tests/hooks/unsaved-guard.test.tsx` for `useUnsavedChangesGuard` (beforeunload, link interception, guarded router, popstate; Stay/Discard) — research R8
- [X] T065 [P] [US2] Playwright `frontend/e2e/notes-save.spec.ts`: create → edit → Save → reload identical; edit without saving → reload → change absent and never shown as saved; offline save → error → Retry; two contexts → conflict → compare → "Use my version" → Save; blank title blocked

### Implementation for User Story 2

- [X] T066 [US2] Migration `supabase/migrations/20261202000400_notes.sql`: table per data-model `notes.id`, `notes.user_id`, `notes.title`, `notes.content`, `notes.content_text`, `notes.title_sort`, `notes.color`, `notes.is_pinned`, `notes.version`, `notes.created_at`, `notes.updated_at`; `unique (id, user_id)`; keyset indexes and trigram GIN indexes from data-model "Indexes"; RLS + forced; column-level update grants (no `user_id`)
- [X] T067 [P] [US2] Implement the rich-text validator in `backend/app/core/richtext.py` (allow-list incl. `image`/`fileAttachment` with only `attachmentId`/`alt`; safe link schemes; depth/size caps; `derive_text()`; `is_blank()`; returns referenced attachment ids) — research R6
- [X] T068 [P] [US2] Define schemas in `backend/app/modules/notes/schemas.py` matching `NoteCreate`, `NoteSave`, `Note`, `NoteSummary`, `NotePage` in contracts/openapi.yaml (title NFC+trim per data-model `notes.title`; color enum per `notes.color`)
- [X] T069 [US2] Implement `backend/app/modules/notes/repo.py` (SQLAlchemy Core; every query filters `user_id`; insert; get; versioned update `… where id and user_id and version returning`; re-select to distinguish 404 vs 409; basic list by `updated_at desc`) — research R7
- [X] T070 [US2] Implement `backend/app/modules/notes/service.py` (validate via richtext, derive `content_text`, NFC/trim title, create/get/save in one `user_tx`, ETag/version handling, conflict details) — depends on T067–T069
- [X] T071 [US2] Implement `backend/app/modules/notes/router.py` (`POST /notes`, `GET /notes`, `GET/PATCH /notes/{note_id}`; `If-Match`/`ETag`; rate limit writes) and register it in `backend/app/api/v1/router.py`
- [X] T072 [P] [US2] Implement editor configuration in `frontend/lib/editor/extensions.ts` and `frontend/lib/editor/blank.ts` (Tiptap per spike result; link protocols; `image`/`fileAttachment` node views as placeholders until US5)
- [X] T073 [P] [US2] Implement `frontend/lib/hooks/useUnsavedChangesGuard.ts` and `frontend/lib/navigation/guarded-router.ts` (research R8) with the discard dialog `frontend/components/feedback/discard-changes-dialog.tsx` (ui-states #11)
- [X] T074 [US2] Implement `frontend/lib/hooks/useNoteEditor.ts`: draft (title, content, pin, color, tags, attachment ids) separate from the persisted baseline; dirty = draft ≠ baseline; states `clean/dirty/saving/saved/error/conflict` + overlays; save via API client with `If-Match`; on success update baseline+version (frontend-spec §6; data-model "Note editor")
- [X] T075 [US2] Implement editor UI in `frontend/components/editor/note-editor.tsx`, `frontend/components/editor/toolbar.tsx` (role="toolbar", labelled buttons), `frontend/components/editor/save-status.tsx` (ui-states #4–#8), loaded via `next/dynamic` `ssr:false`
- [X] T076 [US2] Implement the conflict panel `frontend/components/editor/conflict-panel.tsx` (side-by-side compare of server vs draft; Load latest with confirm; Use my version → rebase to server version → `dirty`; Copy my text) and deleted-elsewhere dialog `frontend/components/editor/deleted-elsewhere-dialog.tsx` (ui-states #9, #10; research R7)
- [X] T077 [US2] Implement routes `frontend/app/app/notes/new/page.tsx` (unsaved draft; first Save → `POST` → replace URL with `/app/notes/[noteId]`) and `frontend/app/app/notes/[noteId]/page.tsx` (load, "Note not found" for 404)
- [X] T078 [US2] Implement the basic workspace list in `frontend/app/app/page.tsx` and `frontend/components/notes/note-list.tsx` (loading skeleton, "No notes yet" empty state, New note, timestamps in local time — ui-states #1, #2; FR-NOTE-11)
- [X] T079 [US2] US2 review: fresh-context `/code-review` of the US2 diff (Art. I.3–I.4, IV.9, V.4–V.7; FR-NOTE-01..08, -11..14; FR-EDITOR-01..03); report `docs/reports/review-us2.md`; resolve blocking/major

**Checkpoint**: US1 + US2 = smallest viable product; demo-able.

---

## Phase 5: User Story 3 — Organize and find notes (Priority: P2)

**Goal**: Pin, color and tag notes (saved only via Save), manage tags in the sidebar, search
(any script incl. Arabic, plain matching), filter by tag, sort, paginate; pinned first.

**Independent Test**: quickstart.md §4 rows "US3 Organize", "US3 Arabic search".

### Tests for User Story 3 ⚠️ write first, must fail

- [X] T080 [P] [US3] pgTAP `supabase/tests/020_tags.test.sql`: uniqueness on data-model `tags.normalized_name` per `tags.user_id` (case/whitespace variants collide; same name allowed for another user); `note_tags` composite FKs reject a tag of user B on a note of user A (data-model `note_tags.user_id`); deleting a tag removes assignments only; two-user RLS denial
- [X] T081 [P] [US3] API tests `backend/tests/integration/test_tags.py`: create/list (with `note_count`)/rename/delete; duplicate → 409 `DUPLICATE_TAG`; foreign tag id → 404
- [X] T082 [P] [US3] API tests `backend/tests/integration/test_notes_organize.py`: Save with `is_pinned`, `color`, `tag_ids` bumps version; foreign `tag_ids` → 404; pinned-first ordering for every `sort`×`order`; keyset cursor stability across pages; `limit` bounds; tag filter
- [X] T083 [P] [US3] API tests `backend/tests/integration/test_search.py`: title/body substring, case-insensitive Latin, literal `%`/`_`/`\`, Arabic-only, mixed-script, Arabic-with-tashkeel plain-matching expectation (research R12), never another user's notes
- [X] T084 [P] [US3] Perf test `backend/tests/integration/test_search_perf.py`: 1,000 seeded notes for one user, p95 of search/filter/sort < 1 s (SC-005); capture `EXPLAIN` output into `docs/reports/T084.md`
- [X] T085 [P] [US3] Component tests `frontend/tests/notes/organize.test.tsx`: pin/color/tag changes mark the editor `dirty` and persist only on Save; list pin/color indicators are display-only; search debounce 300 ms + abort of stale request; sort control; URL query state; "No results" state (ui-states #3)
- [X] T086 [P] [US3] Playwright `frontend/e2e/organize.spec.ts`: quickstart "US3 Organize" and "US3 Arabic search" rows end-to-end

### Implementation for User Story 3

- [X] T087 [US3] Migration `supabase/migrations/20261202000500_tags.sql`: `tags` per data-model `tags.id`, `tags.user_id`, `tags.name`, `tags.normalized_name`, `tags.created_at`/`updated_at`; `note_tags` per data-model `note_tags.note_id`, `note_tags.tag_id`, `note_tags.user_id` with composite FKs and `(tag_id, note_id)` index; RLS + forced; grants (no updates on `note_tags`)
- [X] T088 [P] [US3] Implement tags module `backend/app/modules/tags/{schemas,repo,service,router}.py` (NFC + trim + collapse spaces before insert per data-model `tags.name`; `note_count`; 409 on unique violation) and register routes
- [X] T089 [US3] Extend notes `repo.py`/`service.py` so `POST /notes` and `PATCH /notes/{note_id}` persist data-model `notes.is_pinned`, `notes.color` and replace `note_tags` from `tag_ids` in the same transaction (research R7)
- [X] T090 [US3] Implement list/search in `backend/app/modules/notes/repo.py` and `backend/app/modules/notes/cursor.py`: allow-listed `sort` (`updated_at`, `created_at`, `title` via data-model `notes.title_sort`) and `order`; ordering `is_pinned desc, <sort>, id`; escaped `ILIKE` on `title`/`content_text`; tag filter; opaque base64url cursor; `limit` ≤ 100 (research R12)
- [X] T091 [P] [US3] Implement the sidebar tag manager `frontend/components/tags/tag-manager.tsx` (create, rename, delete with confirm; toasts — ui-states #19) and tag chips/picker `frontend/components/tags/tag-picker.tsx` (editor draft)
- [X] T092 [P] [US3] Implement pin toggle and color picker in the editor `frontend/components/editor/note-meta-bar.tsx` (draft fields only; 8 tokens + none; accessible names)
- [X] T093 [US3] Implement search, sort and filter controls `frontend/components/notes/list-controls.tsx` (URL-synced `q`/`tag`/`sort`/`order`, 300 ms debounce, abort) and infinite list with pinned group in `frontend/components/notes/note-list.tsx` (display-only pin/color indicators; `next_cursor`)
- [X] T094 [US3] Implement the desktop/tablet sidebar in `frontend/components/layout/sidebar.tsx` (All notes, Pinned, Tags panel, Profile) — research R21
- [x] T095 [US3] US3 review: fresh-context `/code-review` (FR-NOTE-09/10, FR-TAG-*, FR-SEARCH-01, FR-SORT-*, FR-PIN-01, FR-LIST-01, FR-SEC-03/04; database-spec §9); report `docs/reports/review-us3.md`; resolve blocking/major

**Checkpoint**: US1–US3 work independently.

---

## Phase 6: User Story 4 — Permanently delete notes (Priority: P2)

**Goal**: Hard-delete an owned note after confirmation; tag links and attachment rows go with
it; stored objects are removed reliably by the cleanup worker.

**Independent Test**: quickstart.md §4 row "US4 Delete" (attachment part completes once US5 exists).

### Tests for User Story 4 ⚠️ write first, must fail

- [x] T096 [P] [US4] pgTAP `supabase/tests/030_cleanup_jobs.test.sql`: `authenticated` has no access to `storage_cleanup_jobs`; check constraint on data-model `storage_cleanup_jobs.object_path` prefix vs `storage_cleanup_jobs.user_id`; status values per `storage_cleanup_jobs.status`
- [x] T097 [P] [US4] API tests `backend/tests/integration/test_notes_delete.py`: 204 then 404 on get; `note_tags` gone; tags remain; other user → 404; idempotent second delete → 404
- [x] T098 [P] [US4] Job tests `backend/tests/integration/test_cleanup_worker.py`: drains pending jobs; 404 from Storage counts as success; error → `attempt_count`+1, backoff `next_attempt_at`, `last_error_code` is a code only; prefix mismatch is never deleted; two concurrent runs don't double-process (advisory lock)
- [x] T099 [P] [US4] Component test `frontend/tests/notes/delete.test.tsx` and Playwright `frontend/e2e/delete.spec.ts`: Cancel keeps the note; Delete (destructive, Cancel focused by default) removes it from list and direct link (ui-states #15)

### Implementation for User Story 4

- [x] T100 [US4] Migration `supabase/migrations/20261202000600_storage_cleanup_jobs.sql`: table per data-model `storage_cleanup_jobs.id`, `storage_cleanup_jobs.user_id`, `storage_cleanup_jobs.bucket_id`, `storage_cleanup_jobs.object_path`, `storage_cleanup_jobs.reason`, `storage_cleanup_jobs.status`, `storage_cleanup_jobs.attempt_count`, `storage_cleanup_jobs.next_attempt_at`, `storage_cleanup_jobs.last_error_code`, `storage_cleanup_jobs.created_at`, `storage_cleanup_jobs.completed_at`; `(status, next_attempt_at)` index; RLS forced with no grants to `authenticated`/`anon`
- [x] T101 [US4] Implement `DELETE /notes/{note_id}` in `backend/app/modules/notes/{repo,service,router}.py` (hard delete in `user_tx`; 204; 404 when not owned)
- [x] T102 [P] [US4] Implement the privileged service engine `backend/app/jobs/service_db.py` (`SERVICE_DATABASE_URL`, importable only from `app/jobs/`; add a test in `backend/tests/unit/test_import_boundaries.py` that fails if any `app/modules` or `app/core` module imports `app.jobs`)
- [x] T103 [P] [US4] Implement the Storage client `backend/app/integrations/supabase/storage.py` (user-JWT operations for API use; secret-key delete for jobs only; timeouts 3 s/15 s; bounded retries on idempotent calls only — research R19)
- [x] T104 [US4] Implement `backend/app/jobs/cleanup.py` (`drain_cleanup_jobs`: advisory lock, batch, prefix re-check, delete exact path, backoff min(2^(n−1) min, 6 h), alert log at ≥ 10 attempts, audit events per data-model `audit_events.action`) and entrypoint `backend/app/jobs/run.py` (runs steps; structured run counters)
- [x] T105 [US4] Implement delete UI: menu action + `frontend/components/notes/delete-note-dialog.tsx` (ui-states #15), list/cache invalidation, navigation away from deleted note
- [x] T106 [US4] US4 review: fresh-context `/code-review` (Art. I.5, IV.13, V.9; FR-NOTE-07/08; ADR-0004); report `docs/reports/review-us4.md`; resolve blocking/major

**Checkpoint**: deletion works; worker runs locally via `uv run python -m app.jobs.run`.

---

## Phase 7: User Story 5 — Attach images and files (Priority: P3)

**Goal**: Upload images/files (content-sniffed, size/type limited) as staged attachments,
attach them on Save (incl. inline image/file nodes), download via 60 s signed URLs; only the
owner can access; abandoned uploads expire.

**Independent Test**: quickstart.md §4 rows "US5 Attach", "US5 Abandon", "US5 Arabic filename"; US4 row's attachment part.

### Tests for User Story 5 ⚠️ write first, must fail

- [ ] T107 [P] [US5] pgTAP `supabase/tests/040_attachments.test.sql`: constraints on data-model `note_attachments.status`, `note_attachments.note_id`, `note_attachments.expires_at` (staged/attached combination check), `note_attachments.object_path` (owner/id prefix check), `note_attachments.size_bytes`, `note_attachments.bucket_id`; composite FK rejects attaching to another user's note; AFTER DELETE trigger inserts a `storage_cleanup_jobs` row (also on note-delete cascade); two-user RLS denial
- [ ] T108 [P] [US5] pgTAP `supabase/tests/041_storage_policies.test.sql`: bucket `note-attachments` private; select/delete only under own `{user_id}/`; insert requires a matching staged row (direct browser upload without a row is denied)
- [ ] T109 [P] [US5] Unit tests `backend/tests/unit/test_filetypes.py`: allow-list per research R9; `.exe` renamed `.png` rejected; declared ≠ sniffed rejected; OOXML detection; filename sanitization (path segments, control chars, ≤ 255 bytes) and ASCII slug for storage key incl. Arabic name → `file.<ext>` (data-model Storage)
- [ ] T110 [P] [US5] API tests `backend/tests/integration/test_attachments.py`: upload 201 staged; oversize → 413; spoofed → 415; Save with `attachment_ids` attaches (status `attached`, `expires_at` null); omitted on later Save → row deleted + cleanup job; > 20 → 409 `ATTACHMENT_LIMIT`; image node referencing an id not in `attachment_ids` → 422; DELETE staged 204, DELETE attached → 409 `ATTACHMENT_NOT_PENDING`; download returns URL expiring in 60 s; user B → 404 for download/delete/attach
- [ ] T111 [P] [US5] Job test `backend/tests/integration/test_staged_expiry.py`: `purge_expired_staged` deletes expired staged rows only, enqueues cleanup, is idempotent
- [ ] T112 [P] [US5] Component tests `frontend/tests/attachments/attachments.test.tsx`: upload progress/failed/complete chips (ui-states #12–#14), client pre-checks, Remove, retry after a failed note Save re-sends the same staged ids (no re-upload)
- [ ] T113 [P] [US5] Playwright `frontend/e2e/attachments.spec.ts`: quickstart US5 rows; inline image renders after reload; another user cannot open the download

### Implementation for User Story 5

- [ ] T114 [US5] Migration `supabase/migrations/20261202000700_note_attachments.sql`: table per data-model `note_attachments.id`, `note_attachments.user_id`, `note_attachments.note_id`, `note_attachments.bucket_id`, `note_attachments.object_path`, `note_attachments.original_filename`, `note_attachments.content_type`, `note_attachments.size_bytes`, `note_attachments.status`, `note_attachments.expires_at`, `note_attachments.created_at`/`updated_at`; composite FK; checks; indexes; RLS + grants; `app.enqueue_attachment_cleanup()` AFTER DELETE trigger writing `storage_cleanup_jobs` (reason `attachment_deleted`)
- [ ] T115 [US5] Migration `supabase/migrations/20261202000800_storage_note_attachments.sql`: private bucket `note-attachments` (`file_size_limit` 10 MB, `allowed_mime_types` per research R9) and `storage.objects` policies per data-model "Storage"; mirror bucket settings in `supabase/config.toml`
- [ ] T116 [P] [US5] Implement `backend/app/modules/attachments/filetypes.py` (streaming size cap, `filetype` sniffing, text/OOXML checks, extension/declared/sniffed agreement, filename sanitizer + ASCII slug) — research R9
- [ ] T117 [US5] Implement `backend/app/modules/attachments/{schemas,repo,service,router}.py`: `POST /attachments` (insert staged row → upload with user JWT to `{user_id}/{id}/{slug}` → on failure delete row), `DELETE /attachments/{attachment_id}` (staged only), `GET /attachments/{attachment_id}/download` (ownership → 60 s signed URL, `disposition`); rate limit uploads (research R9, R15)
- [ ] T118 [US5] Extend notes `service.py` save path: validate `attachment_ids` (owned, staged or already attached to this note, ≤ 20), attach (data-model `note_attachments.status`/`note_id`/`expires_at` transition), delete omitted attached rows, check every richtext `attachmentId` is in the set; include `attachments` and `attachment_count` in responses
- [ ] T119 [US5] Add `purge_expired_staged` to `backend/app/jobs/cleanup.py` (advisory lock; deletes expired staged rows → trigger enqueues jobs) and call it from `backend/app/jobs/run.py`
- [ ] T120 [P] [US5] Implement attachment UI `frontend/components/attachments/attachment-picker.tsx` and `frontend/components/attachments/attachment-list.tsx` (pre-checks 10 MB/allow-list, progress via XHR upload events, chips, Remove, staged ids kept in the draft)
- [ ] T121 [US5] Implement Tiptap node views `frontend/lib/editor/nodes/image-node.tsx` and `frontend/lib/editor/nodes/file-attachment-node.tsx` (resolve signed URL on demand via `/download`, lazy-load images, refresh on expiry; never store URLs in the document)
- [ ] T122 [US5] US5 review: fresh-context `/code-review` (Art. IV.7–IV.8, V.8; FR-ATTACH-01..06; ADR-0003; database-spec §6–§7); report `docs/reports/review-us5.md`; resolve blocking/major

**Checkpoint**: attachments end-to-end; US4 deletion now also cleans attachment objects.

---

## Phase 8: User Story 6 — Manage profile and account (Priority: P3)

**Goal**: View profile and email, change display name, upload/replace/remove avatar, delete
the account through a retryable, audited workflow.

**Independent Test**: quickstart.md §4 rows "US6 Profile", "US6 Delete account".

### Tests for User Story 6 ⚠️ write first, must fail

- [ ] T123 [P] [US6] pgTAP `supabase/tests/050_profile_account.test.sql`: avatar change trigger enqueues the old data-model `profiles.avatar_path`; `account_deletion_requests` insert only own row (data-model `account_deletion_requests.user_id`); bucket `profile-avatars` private with owner-prefix policies
- [ ] T124 [P] [US6] API tests `backend/tests/integration/test_profile.py`: GET self-heals a missing profile row; PATCH display name validation per data-model `profiles.display_name`; avatar PUT (jpeg/png/webp ≤ 2 MiB; spoofed → 415; oversize → 413) and DELETE; response `avatar_url` is a 60 s signed URL; email comes from the token
- [ ] T125 [P] [US6] API + job tests `backend/tests/integration/test_account_deletion.py`: `DELETE /profile` requires `{"confirm":"DELETE"}` (422 otherwise), returns 202, is idempotent; afterwards the user's token → 401 `ACCOUNT_DELETED`; job advances `requested → storage_purged → auth_deleted → completed` (data-model `account_deletion_requests.status`); simulated Storage and Auth-admin failures retry with backoff and resume (partial-failure tests, backend-spec §12); no rows/objects remain; audit events written
- [ ] T126 [P] [US6] Component tests `frontend/tests/profile/profile.test.tsx` and Playwright `frontend/e2e/profile.spec.ts`: profile edit/reload; avatar upload/remove; account deletion dialog requires typing DELETE (ui-states #16) and signs out

### Implementation for User Story 6

- [ ] T127 [US6] Migration `supabase/migrations/20261202000900_profile_account.sql`: `app.enqueue_avatar_cleanup()` trigger (reason `avatar_replaced`); `account_deletion_requests` per data-model `account_deletion_requests.user_id`, `.status`, `.attempt_count`, `.next_attempt_at`, `.last_error_code`, `.requested_at`, `.completed_at` with RLS; private bucket `profile-avatars` (2 MB; jpeg/png/webp) + policies
- [ ] T128 [US6] Implement `backend/app/modules/profiles/{schemas,repo,service,router}.py`: `GET/PATCH /profile` (self-heal insert), `PUT/DELETE /profile/avatar` (sniff, store at `{user_id}/{uuid}/{slug}` in `profile-avatars`, update `avatar_path`), `DELETE /profile` (confirm phrase → insert request, audit event, invalidate the pending-deletion cache, 202)
- [ ] T129 [P] [US6] Implement `backend/app/jobs/auth_admin.py` (delete user via Auth admin API with the secret key; timeouts; 404 = already deleted)
- [ ] T130 [US6] Implement `backend/app/jobs/account_deletion.py` (advisory lock; per-step idempotent advance; list+delete all objects under `{user_id}/` in both buckets; admin delete; backoff; `last_error_code` codes only; audit events; alert log at ≥ 10 attempts) and call it from `backend/app/jobs/run.py`
- [ ] T131 [US6] Implement `frontend/app/app/profile/page.tsx` with `frontend/components/profile/profile-form.tsx`, `frontend/components/profile/avatar-uploader.tsx` and `frontend/components/profile/delete-account-dialog.tsx` (typed DELETE; on 202 sign out → `/login`; backup-retention note from spec Assumptions)
- [ ] T132 [US6] US6 review: fresh-context `/code-review` (Art. IV.6, IV.12; FR-PROFILE-01..06; research R11); report `docs/reports/review-us6.md`; resolve blocking/major

**Checkpoint**: account lifecycle complete.

---

## Phase 9: User Story 7 — Comfortable use on any device and theme (Priority: P3)

**Goal**: Responsive three/two/one-pane layouts, light/dark/system themes, keyboard and
screen-reader accessibility, and every UI state rendered and announced.

**Independent Test**: quickstart.md §4 row "US7 Devices".

### Tests for User Story 7 ⚠️ write first, must fail

- [ ] T133 [P] [US7] Playwright a11y matrix `frontend/e2e/a11y.spec.ts`: core flows at 375/820/1440 × light/dark with axe (no serious/critical), keyboard-only completion, no horizontal overflow, ≥ 44 px touch targets on mobile (SC-008)
- [ ] T134 [P] [US7] Component tests `frontend/tests/ui/states.test.tsx`: every state in contracts/ui-states.md (#1–#20) renders with the specified role/announcement; theme switcher persists per device and defaults to system

### Implementation for User Story 7

- [ ] T135 [US7] Implement responsive layouts in `frontend/app/app/layout.tsx` and `frontend/components/layout/workspace.tsx` (≥ 1280 three panes; 768–1279 drawer sidebar via `sheet`; < 768 list and editor as separate screens with back button) — research R21
- [ ] T136 [P] [US7] Implement the theme switcher `frontend/components/layout/theme-switcher.tsx` (light/dark/system; next-themes)
- [ ] T137 [P] [US7] Implement remaining feedback components `frontend/components/feedback/{service-error-panel,rate-limit-toast,success-toast}.tsx` (ui-states #18–#20; `request_id` under "Details")
- [ ] T138 [US7] Accessibility and RTL pass across `frontend/components/**`: labels, `aria-invalid`/`aria-describedby`, focus management on dialogs and route changes, visible focus ring, `dir="auto"` on note titles/content/list items for Arabic
- [ ] T139 [US7] US7 review: fresh-context `/code-review` (Art. I.7; FR-UI-01..04; frontend-spec §2, §4, §12); report `docs/reports/review-us7.md`; resolve blocking/major

**Checkpoint**: all user stories complete.

---

## Phase 10: Polish, Hardening & Delivery (cross-cutting)

**Purpose**: Contract fidelity, security hardening, deployment, operations, and final
validation.

- [ ] T140 [P] Contract test `backend/tests/contract/test_openapi_contract.py`: FastAPI `/openapi.json` matches `specs/001-mynotes-mvp/contracts/openapi.yaml` (paths, methods, schemas, status codes, error codes) — research R17
- [ ] T141 [P] Rate-limit tests `backend/tests/integration/test_rate_limits.py` (429 `RATE_LIMITED` with `retry_after_seconds` on uploads, writes, account deletion) and Supabase-outage tests `backend/tests/integration/test_outages.py` (DB/Storage timeouts → 503 `SERVICE_UNAVAILABLE`; no automatic retry of writes — research R19)
- [ ] T142 [P] Security pass: run `pip-audit`, `pnpm audit --prod`, `ruff --select S`, and a fresh-context `/security-review`; record and fix critical/high in `docs/reports/T142.md` (Art. VI.10)
- [ ] T143 [P] Create `backend/Dockerfile` (python:3.12-slim, non-root user, `uv sync --frozen --no-dev`, uvicorn) and `render.yaml` (web service `mynotes-api` region frankfurt, health check `/api/v1/ready`; cron job `mynotes-jobs` `*/10 * * * *` `python -m app.jobs.run`; env vars `sync: false`; secret key + `SERVICE_DATABASE_URL` only on the cron job) — research R1, R18
- [ ] T144 [P] Configure Vercel for `frontend/` in `frontend/vercel.json` (functions region `dub1`) and document env vars in `README.md`
- [ ] T145 Create `.github/workflows/db-migrate.yml`: environment `test` → `supabase db push` to `mynotes-test` → run `supabase test db`, the API integration tests and the RLS spike suite (T031) **through the `mynotes-test` Supavisor pooler** → environment `production` (required approval) → `supabase db push` to production (research R5)
- [ ] T146 Write the operations section of `README.md`: deploy steps (quickstart §5), rollback (Vercel promote, Render rollback, forward-fix migrations), backup/PITR facts for the chosen Supabase plan, RPO/RTO (`TODO(owner)`, interim ≤ 24 h / ≤ 4 h), storage-vs-database backup caveat (research R20)
- [ ] T147 Rehearse a restore into `mynotes-test`, run pgTAP + smoke tests, and record duration and outcome in `docs/reports/T147.md` (research R20)
- [ ] T148 Run the full quickstart.md §3 command set and every §4 validation row locally; additionally run a timed Playwright journey (`frontend/e2e/first-run.spec.ts`: signup → verify via Mailpit → login → create and save first note) and assert it completes in < 3 minutes of scripted time (SC-001); record results in `docs/reports/T148.md`
- [ ] T149 Production smoke test per quickstart §5 step 5 (US1, US2, US5 rows with a test account, then delete that account); record in `docs/reports/T149.md`
- [ ] T150 Final review: fresh-context `/code-review` of the whole MVP against the constitution Definition of Done and spec MVP completion criteria; report `docs/reports/review-final.md`; no unresolved blocking/major findings

---

## Dependencies & Execution Order

### Phase dependencies

- **Phase 1 Setup** → no dependencies.
- **Phase 2 Foundational** → depends on Setup; **blocks all stories**. The RLS spike T031 and
  review T041 must pass.
- **US1 (P1)** → after Foundational.
- **US2 (P1)** → after Foundational. Its E2E tests need sign-in from US1, so finish US1 first
  (or seed a session in tests).
- **US3 (P2)** → after US2 (extends the notes save path and list).
- **US4 (P2)** → after US2 (deletes notes); creates `storage_cleanup_jobs` and the worker.
- **US5 (P3)** → after US2 (save path, editor nodes) **and US4** (cleanup outbox and worker).
- **US6 (P3)** → after US1 and **US4** (outbox/worker; avatar cleanup). Independent of US2,
  US3 and US5.
- **US7 (P3)** → after the UI of the stories it covers (US1–US6). It can start in parallel
  for layout and theme work after US2.
- **Phase 10 Polish** → after all desired stories.

```text
Setup → Foundational(+RLS gate) → US1 → US2 ─┬─→ US3 ───────────────┐
                                             ├─→ US4 ─┬─→ US5 ──────┤
                                             │        └─→ US6 ──────┼─→ US7 → Polish
                                             └──────────────────────┘
```

### Within each story

Tests (fail first) → migration → backend schemas/repo → service → router → frontend
lib/hooks → components/routes → review task. A story's review task is its exit gate.

### Parallel opportunities

- **Setup**: T003–T007 and T009–T012 run in parallel.
- **Foundational**: T017–T018, T019–T021, T023, and T028–T030 run in parallel; frontend
  T032–T033, T035 and T037–T040 run in parallel with the backend core.
- **Story tests**: all `[P]` test tasks of a story can be written together.
- **After US2**: US3 and US4 can proceed in parallel. After US4, US5 and US6 can proceed in
  parallel.

---

## Parallel Example: User Story 2

```bash
# Tests first, in parallel:
Task: "T057 pgTAP supabase/tests/010_notes.test.sql"
Task: "T058 Unit tests backend/tests/unit/test_richtext.py"
Task: "T059 API tests backend/tests/integration/test_notes_crud.py"
Task: "T060 Isolation tests backend/tests/integration/test_notes_isolation.py"
Task: "T063 Component tests frontend/tests/editor/note-editor.test.tsx"
Task: "T064 Hook tests frontend/tests/hooks/unsaved-guard.test.tsx"

# Then independent implementation files in parallel:
Task: "T067 backend/app/core/richtext.py"
Task: "T068 backend/app/modules/notes/schemas.py"
Task: "T072 frontend/lib/editor/extensions.ts"
Task: "T073 frontend/lib/hooks/useUnsavedChangesGuard.ts"
```

## Parallel Example: User Story 5

```bash
Task: "T107 pgTAP supabase/tests/040_attachments.test.sql"
Task: "T108 pgTAP supabase/tests/041_storage_policies.test.sql"
Task: "T109 Unit tests backend/tests/unit/test_filetypes.py"
Task: "T112 Component tests frontend/tests/attachments/attachments.test.tsx"
# then
Task: "T116 backend/app/modules/attachments/filetypes.py"
Task: "T120 frontend/components/attachments/attachment-picker.tsx"
```

---

## Implementation Strategy

### MVP first (US1 + US2)

1. Phase 1 Setup → Phase 2 Foundational. **Stop if the RLS spike T031 fails** and report;
   the data-access design (ADR-0001) must be revisited with the owner.
2. US1 (secure access): validate quickstart US1 rows.
3. US2 (write and save): validate quickstart US2 rows. **This is the smallest viable
   product**, ready to demo and optionally deploy to a preview.

### Incremental delivery

4. US3 (organize and find) → US4 (delete) → US5 (attachments) → US6 (profile and account) →
   US7 (device/theme/a11y pass). Each one is reviewed, tested and demonstrable on its own.
5. Phase 10: contract fidelity, hardening, deploy through `mynotes-test`, restore rehearsal,
   production smoke test, final review.

### Stop/ask points (owner approval required — constitution Art. VIII.10)

- The RLS spike T031 fails, or the Tiptap spike T056 returns no-go.
- Any change to contracts, the data model, security or scope beyond the design docs.
- Buying Supabase PITR or choosing RPO/RTO (T146).

---

## Notes

- `[P]` = different files and no dependency on an incomplete task. `[USn]` maps the task to
  spec.md user stories.
- Field constraints live in data-model.md; tasks cite `Entity.field` rather than restating them.
- Commit after each task or logical group, on a feature branch, with the attribution required
  by the session settings.
- Every phase ends with a fresh-context review. Blocking and major findings must be resolved
  before moving on.
