# MyNotes

A private, responsive personal notes web app. Users sign in with email/password or Google, write
rich-text notes that are saved only when they press **Save**, and organize them with pins, colors
and tags.

- **Frontend**: Next.js 14 (App Router), TypeScript, Tailwind, shadcn/ui — `frontend/`
- **Backend**: FastAPI modular monolith (Python 3.12, uv) — `backend/`
- **Data platform**: Supabase (Postgres, Auth, private Storage) — `supabase/`
- **Design docs**: [`specs/001-mynotes-mvp/`](specs/001-mynotes-mvp/) (spec, plan, data model,
  API contract), [`docs/adr/`](docs/adr/) (architecture decisions),
  [constitution](.specify/memory/constitution.md)

The step-by-step run and validation guide is
[`specs/001-mynotes-mvp/quickstart.md`](specs/001-mynotes-mvp/quickstart.md).

## Prerequisites

| Tool | Version |
|---|---|
| Docker Desktop | running (the local Supabase stack runs in containers) |
| Supabase CLI | ≥ 2.x (developed with 3.5) |
| Node.js / pnpm | 26 LTS / 12.x |
| Python / uv | 3.12 (`uv python install 3.12`) / latest |
| Git | any recent |

## Setup

```powershell
pnpm install                 # frontend dependencies (pnpm workspace)
cd backend; uv sync; cd ..   # backend dependencies

pnpm supabase:keygen         # local ES256 JWT signing key (gitignored)
supabase start               # local Postgres/Auth/Storage + Studio + Mailpit
supabase db reset            # apply migrations + seed.sql
supabase status              # URLs and keys for the .env files

Copy-Item backend/.env.example backend/.env
Copy-Item frontend/.env.example frontend/.env.local
```

## Environment variables

Each app has a `.env.example` listing every variable with placeholders only. Real values live in
`backend/.env` and `frontend/.env.local` locally (both gitignored) and in the Render / Vercel
environment in production.

| Variable | Used by | Notes |
|---|---|---|
| `DATABASE_URL` | API | `mynotes_api` role through the transaction pooler |
| `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` | API | JWKS and Storage calls |
| `CORS_ORIGINS` | API | comma-separated allowed origins |
| `SERVICE_DATABASE_URL`, `SUPABASE_SECRET_KEY` | cron job only | the web service refuses to start with the secret key |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `NEXT_PUBLIC_API_BASE_URL` | web | public, shipped to the browser |

## Database migrations

Migrations are SQL files in `supabase/migrations/`, created with `supabase migration new <name>`.
Apply them locally with `supabase db reset`. Applied migrations are never edited; fix forward
with a new migration. Production changes go through the `db-migrate` workflow
(test project → approval → production).

## Tests

```powershell
cd backend; uv run ruff check .; uv run ruff format --check .; uv run mypy app; uv run pytest
supabase test db                                          # pgTAP: constraints + RLS
pnpm -C frontend lint; pnpm -C frontend typecheck; pnpm -C frontend test; pnpm -C frontend build
pnpm -C frontend e2e                                      # Playwright (stack + api + web running)
```

## Run

```powershell
pnpm dev:api     # API on http://localhost:8000
pnpm dev         # web on http://localhost:3000
cd backend; uv run python -m app.jobs.run   # background jobs, once
```

## Operations

_To be written in T146: deploy steps, rollback, backups/PITR, RPO/RTO, storage backup caveat._
