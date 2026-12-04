# Implementation Plan: MyNotes MVP — Private Personal Notes

**Branch**: `001-mynotes-mvp` | **Date**: 2026-12-02 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification `specs/001-mynotes-mvp/spec.md` and the owner's backend
specification [backend-spec.md](./backend-spec.md), database specification
[database-spec.md](./database-spec.md) and frontend specification
[frontend-spec.md](./frontend-spec.md) (all merged 2026-12-02; resolutions in their prefaces
and in research R2, R4–R7, R9, R10, R12, R14, R17, R19–R21)

**Artifacts**: [research.md](./research.md) · [data-model.md](./data-model.md) ·
[contracts/openapi.yaml](./contracts/openapi.yaml) · [contracts/ui-states.md](./contracts/ui-states.md) ·
[quickstart.md](./quickstart.md) · ADRs in [`docs/adr/`](../../docs/adr/)

## Summary

MyNotes is a private notes web app. Users sign in with email/password or Google, write
rich-text notes that are persisted only on explicit Save (with conflict detection), and
organize notes with pins, colors and private tags. They can search and sort, attach files, and
manage or delete their account.

**Technical approach**: a pnpm/uv monorepo.
- **Next.js 15.5** frontend on Vercel (upgraded from 14, ADR-0005). It handles presentation and Supabase Auth sessions only.
- **FastAPI modular monolith** on Render, Frankfurt. It owns every business rule and data
  operation through a versioned REST API (`/api/v1`).
- **Supabase** in eu-west-1 (Ireland): Postgres, Auth and private Storage.
- **Database access** (ADR-0001): FastAPI reaches Postgres directly. Each request runs in one
  transaction that sets the verified user's JWT claims, so **RLS evaluates as the user**. It
  logs in through a least-privilege role, and tables sit in a schema hidden from the Data API.
- **Files** (ADR-0003, ADR-0004): uploads are content-sniffed by the API and kept `staged`
  until the note is saved, then `attached`. Storage cleanup is fed by database triggers and drained by a
  retrying Render Cron Job.

## Technical Context

**Language/Version**: Python 3.12 (API, jobs); TypeScript 5.x strict on Node 26 LTS (web)

**Primary Dependencies**:
- **API:** FastAPI, Pydantic v2, pydantic-settings, SQLAlchemy 2 (async Core), asyncpg, PyJWT[crypto],
  httpx, filetype, structlog, slowapi, uvicorn.
- **Web:** Next.js 15.5.x (App Router), React 19 (ADR-0005; was 14.2.x / React 18), Tailwind CSS, shadcn/ui
  (Radix), @supabase/ssr + @supabase/supabase-js (auth only), @tanstack/react-query, Tiptap 2
  (StarterKit, Underline, Link), zod, next-themes.

**Storage**: Supabase PostgreSQL 15+ (schema `app`, extensions pg_trgm/pgcrypto); Supabase
Storage private buckets `note-attachments` (10 MiB) and `profile-avatars` (2 MiB); a second
free Supabase project `mynotes-test` (eu-west-1) for migration testing and restore rehearsal

**Testing**: pytest + pytest-asyncio + httpx (API unit, integration, contract); pgTAP via
`supabase test db` (constraints, RLS, cross-user denial); Vitest + React Testing Library
(components and UI states); Playwright + @axe-core/playwright (E2E, a11y, 3 viewports × 2 themes)

**Target Platform**: Evergreen browsers (Chrome, Edge, Firefox, Safari; current and previous
major); API in a Linux container on Render (Frankfurt); web on Vercel (functions in `dub1`)

**Project Type**: Web application: frontend + backend + managed data platform (monorepo)

**Performance Goals**: Save confirmed < 2 s p95 (SC-004); list, search and sort < 1 s p95 for
1,000 notes per user (SC-005); first sign-up to first saved note < 3 min (SC-001)

**Constraints**:
- **Security:** user isolation must be 100% (SC-002); no autosave; no silent overwrite
  (SC-003).
- **Request limits:** JSON body ≤ 2 MiB; note content ≤ 1 MB; attachments ≤ 10 MiB and ≤ 20 per
  note; signed URLs live 60 s.
- **Cleanup:** within 24 h (SC-006, SC-007).
- **Logging:** no tokens, note bodies or file contents in logs.

**Scale/Scope**: About 10k users and about 1k notes per user at the upper end; about 12 screens
(auth ×5, notes list/editor, tags, profile, settings, errors); 20 API operations

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-checked after Phase 1 design — result below.*

| Article | Gate | How the design satisfies it | Pre | Post |
|---|---|---|---|---|
| I.1–2 | Individual, private, responsive web only | Single-owner data model; no sharing endpoints; 3 responsive layouts (R16) | ✅ | ✅ |
| I.3 | No silent persistence | Everything (title, content, pin, color, tags, attachments) is sent only by Save; no separate attribute endpoints; no browser-storage drafts (R7, R13, R21) | ✅ | ✅ |
| I.4 | Title and content mandatory | Client + API + DB `check` constraints (data-model validation) | ✅ | ✅ |
| I.5 | Permanent delete after confirmation; no Trash | `DELETE /notes/{id}` is a hard delete; confirmation dialog (ui-states #15) | ✅ | ✅ |
| I.7 | Accessibility and feedback | ui-states contract (20 states); axe in E2E (SC-008) | ✅ | ✅ |
| II | Approved stack only | Next 15.5.x (ADR-0005), FastAPI, Supabase PG/Auth/Storage, pytest/Vitest/RTL/Playwright, Vercel + Render; secrets in Render/Vercel env, no Vault needed | ✅ | ✅ |
| II.10 | Monorepo, no microservices | One API service + one cron job built from the same code base (same image) | ✅ | ✅ |
| III.1–2 | Next = presentation/auth; FastAPI = rules | Web uses Supabase only for auth; all data via `/api/v1` (R13) | ✅ | ✅ |
| III.3 | Browser never queries tables | Tables in a non-exposed `app` schema; `anon` has no grants (R3) | ✅ | ✅ |
| III.4 | Identity from verified claims | JWKS verification; `sub` only (ADR-0002) | ✅ | ✅ |
| III.6 | Bytes in Storage, metadata in PG | `app.note_attachments` + private buckets | ✅ | ✅ |
| III.7 | Documented contracts | `contracts/openapi.yaml`, plus a contract test against the live schema | ✅ | ✅ |
| IV.1–3 | Deny by default, owner on every row, RLS | Global auth dependency; `user_id` FK everywhere (immutable via column grants); `force row level security`; composite FKs block cross-user tags and attachments | ✅ | ✅ |
| IV.4 | JWT verification and rotation | ADR-0002 | ✅ | ✅ |
| IV.5, IV.14 | No privileged secrets in browser or VCS; per-env secrets | Secret key and service DB URL only on the Render cron job; `.env.example` placeholders; web service refuses to start with a secret key (R18) | ✅ | ✅ |
| IV.6 | User token for user-scoped ops; service ops audited | DB through the RLS context; Storage calls with the user JWT; jobs audited (ADR-0001/0004) | ✅ | ✅ |
| IV.7–8 | Private buckets, short signed URLs, file validation | ADR-0003 (sniffing, allow-list, 60 s URLs, bucket limits) | ✅ | ✅ |
| IV.9 | IDOR/BOLA prevention | Owner checks in SQL + RLS; foreign ids → 404; pgTAP and pytest cross-user suites | ✅ | ✅ |
| IV.10 | CORS, headers, rate limits, parameterized SQL, size limits | R14, R15; SQLAlchemy bound parameters only | ✅ | ✅ |
| IV.11 | Safe logging | structlog redaction; correlation ids (R14) | ✅ | ✅ |
| IV.12–13 | Retryable account deletion and storage cleanup | R10, R11, ADR-0004 | ✅ | ✅ |
| V.1–3 | UUIDs, constraints, versioned migrations | data-model; Supabase CLI migrations; no manual prod edits (R5) | ✅ | ✅ |
| V.4 | JSONB + searchable text | `notes.content` + server-derived `content_text` with trigram indexes (any script, incl. Arabic; R12) | ✅ | ✅ |
| V.5 | UTC timestamptz | All timestamps `timestamptz`; client formats locally | ✅ | ✅ |
| V.6–7 | Observable save; optimistic concurrency | Editor state machine; `If-Match` version (R7) | ✅ | ✅ |
| V.8–9 | Staged uploads; idempotent cleanup | ADR-0003/0004 | ✅ | ✅ |
| VI | OpenAPI, explicit schemas, problem errors, typing, config validation, pagination, pinned deps | R14, R17, R18; keyset pagination ≤ 100 | ✅ | ✅ |
| VII | Tests at every layer, no prod data | Testing stack above; CI jobs (R17); E2E covers the 5 constitution journeys | ✅ | ✅ |
| VIII | Claude Code implements and reviews in separate passes (constitution v2.0.0) | tasks.md will be small and dependency-ordered with acceptance criteria and verification steps; each phase ends with a fresh-context review task (`/code-review`) and an implementation report | ✅ | ✅ |
| IX | Monorepo, env files, migration review, reproducible deploys and rollback, README | `render.yaml`, Vercel config, `db-migrate.yml` with approval; rollback in quickstart §5 | ✅ | ✅ |
| X | Definition of Done | Encoded as the per-task checklist in tasks.md | ✅ | ✅ |

**Result**: PASS, with no violations, so Complexity Tracking is empty.

## Project Structure

### Documentation (this feature)

```text
specs/001-mynotes-mvp/
├── spec.md
├── plan.md              # this file
├── research.md          # Phase 0 — decisions R1–R18
├── data-model.md        # Phase 1 — tables, RLS, triggers, state machines
├── quickstart.md        # Phase 1 — run & validation guide, deploy summary
├── contracts/
│   ├── openapi.yaml     # Phase 1 — REST contract /api/v1
│   └── ui-states.md     # Phase 1 — UX state contract
├── checklists/requirements.md
└── tasks.md             # Phase 2 — created by /speckit-tasks
docs/adr/                # 0001–0004 architecture decision records
```

### Source Code (repository root)

```text
backend/                                  # FastAPI modular monolith (Python 3.12, uv) — layout per backend-spec §2
├── app/
│   ├── main.py                           # app factory, middleware, exception handlers
│   ├── api/v1/router.py                  # aggregates module routers under /api/v1 (+ health, ready)
│   ├── core/
│   │   ├── config.py                     # pydantic-settings, validated at startup
│   │   ├── security.py                   # JWT/JWKS verification, CurrentUser dependency, CORS, headers, rate limiter, body limit
│   │   ├── db.py                         # engine (mynotes_api), user_tx dependency (RLS context, statement_timeout)
│   │   ├── exceptions.py                 # AppError hierarchy → {"error": {...}} envelope; overrides FastAPI defaults
│   │   ├── logging.py                    # structlog + redaction, X-Request-ID
│   │   └── richtext.py                   # Tiptap JSON allow-list validation + text derivation
│   ├── integrations/supabase/
│   │   ├── jwks.py                       # cached JWKS client (rotation, timeouts, bounded retry)
│   │   └── storage.py                    # Storage REST client (user JWT; timeouts; idempotent retries)
│   ├── modules/                          # one layout per module: router → service → repo (+ schemas)
│   │   ├── profiles/  {router,schemas,service,repo}.py   # includes DELETE /profile (account deletion request)
│   │   ├── notes/     {router,schemas,service,repo,cursor}.py
│   │   ├── tags/      {router,schemas,service,repo}.py
│   │   └── attachments/ {router,schemas,service,repo,filetypes}.py
│   └── jobs/                             # the ONLY place with privileged access
│       ├── run.py                        # entrypoint for the Render cron job
│       ├── service_db.py                 # SERVICE_DATABASE_URL engine
│       ├── auth_admin.py                 # Supabase Auth admin client (secret key) — delete user only
│       ├── cleanup.py                    # purge expired staged + drain storage_cleanup_jobs
│       └── account_deletion.py
├── tests/{unit,integration,contract}/
└── pyproject.toml, uv.lock, Dockerfile, .env.example, api.http
frontend/                                 # Next.js 15 App Router (pnpm)
    ├── app/
    │   ├── page.tsx                      # "/" → redirect by auth state
    │   ├── (public)/login/page.tsx, (public)/signup/page.tsx
    │   ├── auth/callback/route.ts        # PKCE code exchange (OAuth, email verification, reset)
    │   ├── auth/{verify,forgot-password,reset-password}/page.tsx
    │   └── app/                          # protected (middleware) — routes per research R21
    │       ├── layout.tsx                # shell: sidebar (notes, pinned, tags panel, profile), theme switcher
    │       ├── page.tsx                  # workspace: list (+ editor pane on desktop)
    │       ├── notes/new/page.tsx        # unsaved draft
    │       ├── notes/[noteId]/page.tsx   # edit owned note
    │       └── profile/page.tsx          # profile, avatar, email, account settings/deletion
    ├── components/{ui,notes,editor,tags,attachments,auth,feedback,layout}/
    ├── lib/
    │   ├── api/                          # typed client (types generated from backend /openapi.json)
    │   ├── supabase/{client,server,middleware}.ts
    │   ├── editor/                       # tiptap config, image/fileAttachment nodes, blank detection (loaded via next/dynamic)
    │   └── hooks/{useUnsavedChangesGuard,useNoteEditor}.ts
    ├── middleware.ts                     # session refresh + route protection
    ├── tests/                            # vitest + RTL
    ├── e2e/                              # playwright + axe
    ├── next.config.mjs (CSP/headers), tailwind.config.ts, .env.example, package.json
supabase/
├── config.toml                           # auth providers, rate limits, buckets, signing keys
├── migrations/                           # 0001_schema … 000N (schema app, RLS, storage, triggers, roles)
├── tests/                                # pgTAP: constraints, rls_isolation, storage_policies, triggers
└── seed.sql                              # local only: test users/notes, local mynotes_api password
docs/adr/
.github/workflows/{ci.yml,db-migrate.yml}, .github/dependabot.yml
render.yaml                               # web service + cron job, region frankfurt
pnpm-workspace.yaml, package.json (root scripts), README.md, .gitignore
```

**Structure Decision**: A web-application monorepo. `frontend/` and `backend/` (folder name
from backend-spec §2; `frontend/` mirrors it) are separately deployable (Vercel / Render) from
one repository. Backend-spec §2's separate top-level `api/v1/endpoints/`, `schemas/` and
`services/` folders are consolidated into the per-module layout so each concern has exactly
one home; `api/v1/router.py` only wires the module routers. `supabase/` holds all database and storage
infrastructure as code. API modules follow `router → service → repo`: routers only map HTTP,
services hold business rules and transactions, and repos hold SQL. Privileged code is
physically isolated in `app/jobs/`.

## Delivery Phases (input for `/speckit-tasks`)

Each phase ends in a demonstrable, tested increment. Tasks within a phase are small and ordered
by dependency (Art. VIII.9).

| Phase | Content | Exit criteria |
|---|---|---|
| **P0 Foundation** | Monorepo scaffold, tooling, CI skeleton, `.env.example`s, README; Supabase config + migration 1 (schema `app`, roles, profiles + trigger); API core (config, db/user_tx, JWKS security, error envelope, logging, health/ready, timeouts); **RLS spike against the local Supabase stack** (R2); JWT test matrix (R4); web shell, Supabase SSR auth plumbing, theme | CI green; `/api/v1/ready` OK; pgTAP roles/grants pass; **RLS spike suite passes (blocks all later phases)** |
| **P1 = US1 Access** | Register, verify, login, Google, reset, logout, middleware protection, auth-expired handling | E2E registration/login journey; 401 tests |
| **P2 = US2 Notes core** | **Tiptap spike** (R6; gates the editor dependency); notes migration + RLS; rich-text validator (incl. image/fileAttachment nodes); create/get/save (If-Match)/list basic; `/app`, `/app/notes/new`, `/app/notes/[noteId]`; editor with `clean/dirty/saving/saved/error/conflict` states, blank validation, navigation guard, conflict compare/reapply, failure states | Spike report accepted; E2E create/edit/save, unsaved-not-persisted, conflict compare/reapply; pgTAP + pytest isolation suites |
| **P3 = US3 Organize** | Tags migration (composite FKs); tags CRUD + sidebar tag manager; pin/color/tags in the editor draft, saved via `PATCH /notes/{id}`; search/sort/cursor (any script, Arabic plain matching); list UI with filters and empty states | E2E search/filter incl. Arabic and mixed-script cases; `EXPLAIN` checks; SC-005 perf test with 1,000 seeded notes |
| **P4 = US4 Delete** | Hard delete + cleanup-queue triggers; job runner (`cleanup.py`) + Render cron | E2E permanent deletion; job idempotency tests |
| **P5 = US5 Attachments** | Buckets + storage policies; upload pipeline + sniffing; attach on save; signed URLs; staged-expiry purge; upload UI states | E2E attachment flow; spoofed/oversize/cross-user tests |
| **P6 = US6 Profile/Account** | Profile + avatar; account deletion request + job steps + audit | E2E profile; deletion job integration test |
| **P7 = US7 + Hardening** | Responsive/a11y pass, axe matrix, CSP, rate limits, dependency audit, `render.yaml`, Vercel config, `db-migrate.yml` (test project `mynotes-test` → approval → prod), backup/PITR confirmation + restore rehearsal, production runbook | SC-008 matrix green; migrations promoted through `mynotes-test`; restore rehearsal recorded; production smoke test (quickstart §5) |

## Requirements Traceability

| Requirement(s) | Contract / design element | Verified by |
|---|---|---|
| FR-AUTH-01..07 | Supabase Auth (email, Google, PKCE callback), `@supabase/ssr` middleware | E2E auth journey |
| FR-AUTH-08, FR-SEC-02 | Global `CurrentUser` dependency; Next middleware; RLS | pytest 401/404 suites, pgTAP |
| FR-PROFILE-01..05 | `GET/PATCH /profile`, `PUT/DELETE /profile/avatar`, `app.profiles` | pytest, E2E |
| FR-PROFILE-06 | `DELETE /profile`, `account_deletion_requests`, job (R11) | job integration + partial-failure/retry tests |
| FR-NOTE-01/02/03/14 | `POST /notes`, `PATCH /notes/{id}` | pytest, E2E |
| FR-NOTE-04/05 | ui-states #4–7, #11; `useUnsavedChangesGuard` | RTL, E2E |
| FR-NOTE-06 | Client check + `richtext.py` + DB checks | RTL, pytest, pgTAP |
| FR-NOTE-07/08 | `DELETE /notes/{id}` (hard), ui-states #15 | E2E |
| FR-NOTE-09/10 | `is_pinned`/`color` in `POST /notes` and `PATCH /notes/{id}` (Save only), color check constraint | pytest, RTL (dirty on pin/color), E2E |
| FR-NOTE-11 | `created_at`/`updated_at` in Note schemas; client local formatting | RTL |
| FR-NOTE-12/13 | `If-Match` + `409 NOTE_VERSION_CONFLICT`; ui-states #9 | pytest concurrency tests, E2E (two contexts) |
| FR-EDITOR-01..03 | Tiptap config; allow-list validator; link protocols | RTL, pytest (XSS payloads) |
| FR-ATTACH-01..06 | `/attachments`, buckets + storage RLS, attach-on-save, staged-expiry purge, ui-states #12–14 | pytest, pgTAP, E2E |
| FR-TAG-01..04, FR-SEC-03 | `/tags` (manager), `tag_ids` in note Save, composite FKs | pgTAP, pytest |
| frontend-spec §3–§13 | Routes, layouts, editor state names, conflict compare/reapply, inline image/file nodes, Tiptap spike, debounce/cancellation, URL list state, lazy editor (R6, R7, R21) | RTL, Playwright (incl. mobile + keyboard), Tiptap spike report |
| FR-SEARCH-01, FR-SORT-01..03, FR-PIN-01, FR-LIST-01 | `GET /notes` params, trigram + keyset (R12) | pytest ordering matrix, perf test |
| FR-SEC-01, FR-SEC-04 | `user_id` on all tables, RLS, owner-scoped queries | pgTAP (two users), pytest |
| database-spec §4, §9, §11, §13 | Immutable ownership, two-user RLS suite, Arabic search cases (R12), test-project promotion (R5), backup/restore rehearsal (R20) | pgTAP, pytest, db-migrate workflow run, restore runbook |
| FR-SEC-05 | structlog redaction | unit test asserting redaction |
| FR-SEC-06 | Supabase Auth rate limits + slowapi | config review + pytest 429 |
| FR-UI-01..04 | next-themes, responsive layouts, shadcn/Radix, ui-states | Playwright × axe matrix |
| backend-spec §3, §11, §12 | JWKS test matrix (R4); RLS spike (R2); `/ready`, timeouts, idempotent-only retries, 503 mapping (R19); error envelope (R14) | pytest auth matrix, RLS spike suite, outage simulation tests |
| SC-001..009 | see quickstart §4 and the phase exit criteria | E2E timing, perf test, job tests, usability session (SC-009) |

## Complexity Tracking

No constitution violations; nothing to justify.
