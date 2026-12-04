# MyNotes

A private, responsive personal notes web app. Users sign in with email/password or Google, write
rich-text notes that are saved only when they press **Save**, and organize them with pins, colors
and tags.

- **Frontend**: Next.js 15.5 (App Router, React 19; ADR-0005), TypeScript, Tailwind, shadcn/ui — `frontend/`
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

## Authentication setup

Sign-in uses Supabase Auth with the PKCE flow. Every email link (sign-up confirmation, password
reset) and Google sign-in comes back to **`/auth/callback`** on the web app. The callback turns
the one-time code into a session cookie and then opens `/app`, or the reset-password page. A link
only works in the browser where it was requested, and only once.

**Local.** `supabase/config.jsonc` already allows `http://localhost:3000/auth/callback` and the
`127.0.0.1` equivalent. Emails are not really sent: open Mailpit at <http://127.0.0.1:54324> to
read them. After changing `config.jsonc`, run `supabase stop` and then `supabase start`.

**Production (hosted Supabase project).** In the dashboard, open **Authentication → URL
Configuration** and set:

- **Site URL**: the web app's address, for example `https://mynotes.example.com`.
- **Redirect URLs**: `https://mynotes.example.com/auth/callback**`. Add one entry per environment,
  for example a preview deployment. The trailing `**` is needed because the callback carries a
  `?next=` value.

Keep the default email templates: their `{{ .ConfirmationURL }}` link already returns to
`/auth/callback`. Also turn on **Confirm email**, set the minimum password length to 8, and turn on
**Require current password when updating** (under Authentication → Providers → Email). That
matches `require_current_password` locally: a signed-in session alone can't change the password,
only a reset link or the current password can.

### Google sign-in

1. In Google Cloud Console, open **APIs & Services → OAuth consent screen**. Set it up as
   *External*, with the app name and support email.
2. Go to **Credentials → Create credentials → OAuth client ID**. Choose the type *Web application*.
   - **Authorized JavaScript origins**: the web app's address. For local work, use
     `http://localhost:3000`.
   - **Authorized redirect URIs**: Supabase's callback, *not* the web app's:
     `https://<project-ref>.supabase.co/auth/v1/callback`. For local work, use
     `http://127.0.0.1:54321/auth/v1/callback`.
3. Copy the client ID and secret.
   - **Hosted**: open **Authentication → Providers → Google** and paste them there.
   - **Local**: put them in your shell environment before running `supabase start`, as
     `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` and `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET`
     (`config.jsonc` reads both variables). Never commit them.

Without Google credentials everything else works. Only the Google button fails, at Google's
side.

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
