# Quickstart & Validation Guide: MyNotes MVP

**Feature**: `001-mynotes-mvp` | **Plan**: [plan.md](./plan.md) |
**Contracts**: [openapi.yaml](./contracts/openapi.yaml), [ui-states.md](./contracts/ui-states.md) |
**Data**: [data-model.md](./data-model.md)

This is a run-and-validate guide. Implementation details belong in `tasks.md`.

## 1. Prerequisites

| Tool | Version |
|---|---|
| Docker Desktop | running (needed by the Supabase local stack) |
| Supabase CLI | ≥ 2.x |
| Node.js / pnpm | 26 LTS / 12.x |
| Python / uv | 3.12 (installed by `uv python install 3.12`) / latest |
| Git | any recent |

## 2. Local setup

```powershell
# From the repo root
supabase start                       # local Postgres/Auth/Storage + Studio
supabase db reset                    # apply supabase/migrations + seed.sql
supabase status                      # copy API URL, publishable key, secret key, DB URL

Copy-Item backend/.env.example backend/.env      # fill from `supabase status`
Copy-Item frontend/.env.example frontend/.env.local

cd backend; uv sync; uv run uvicorn app.main:app --reload --port 8000
cd frontend; pnpm install; pnpm dev   # http://localhost:3000
```

- Local email (verification, reset) is captured by Inbucket/Mailpit at the URL shown by
  `supabase status`.
- Local Google OAuth: set `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID/SECRET` in the shell before
  `supabase start` (see `supabase/config.toml`), or skip Google locally.
- Local asymmetric JWT keys: `supabase gen signing-key --algorithm ES256` → path configured in
  `[auth] signing_keys_path`.
- Run background jobs once: `cd backend; uv run python -m app.jobs.run`.

## 3. Automated checks

```powershell
# API
cd backend; uv run ruff check .; uv run ruff format --check .; uv run mypy app; uv run pytest
# DB (constraints + RLS, incl. cross-user denial)
supabase test db
# Web
cd frontend; pnpm lint; pnpm typecheck; pnpm test; pnpm build
# End-to-end (local stack + api + web running)
cd frontend; pnpm exec playwright test
# Contract
npx @redocly/cli lint specs/001-mynotes-mvp/contracts/openapi.yaml
```

Expected: all pass. The OpenAPI document served at `http://localhost:8000/openapi.json` matches
`contracts/openapi.yaml` (contract test in pytest).

## 4. Validation scenarios (by user story)

| Story | Steps | Expected |
|---|---|---|
| US1 Access | `/signup` with `a@test.local` → `/auth/verify` → open verification mail in Mailpit → `/login` → refresh → sign out → open `/app` | Verification sent; `/app` reachable; session survives refresh; after sign-out `/app` redirects to `/login` |
| US1 Reset | "Forgot password" → mail link → set new password → sign in with old (fails) and new (works) | As described |
| US1 Anonymous API | `curl http://localhost:8000/api/v1/notes` | `401` with `{"error": {"code": "UNAUTHORIZED", …}}` |
| US2 Save | New note → type title/content → badge "Unsaved" → Save → reload | "Saved"; content and formatting identical after reload |
| US2 Blank | Title "   " or empty content → Save | Blocked with field messages; API returns `422` if bypassed |
| US2 Failed save | DevTools offline → Save | "Couldn't save", content kept, Retry works once online |
| US2 Conflict | Open the same note in two browser contexts → save in A → save in B → compare → "Use my version" → Save | B shows the conflict panel with a side-by-side compare; A's content is untouched until B deliberately saves again; "Load latest" instead discards B's draft after confirmation |
| US2 Isolation | As user B, `GET /api/v1/notes/<A's note id>` | `404`, no content |
| US3 Organize | In the editor, pin, color and tag a note → badge shows "Unsaved changes" → reload without saving (nothing changed) → repeat and Save; search a body word; sort title asc/desc; reload | Unsaved pin/color/tag changes are not persisted; after Save the pinned group is first and filters/sorts are correct; list URL keeps `q`/`tag`/`sort`; nothing from user B ever appears |
| US3 Arabic search | Save notes titled `ملاحظات الاجتماع` and `Meeting ملخص`, with body `مُرَاجَعَة` (with tashkeel); search `الاجتماع`, `ملخص`, `meet`, `مراجعة` | The first three find their notes; `مراجعة` (no tashkeel) does **not** match `مُرَاجَعَة` (plain matching); text renders right-to-left |
| US4 Delete | Delete a note with an attachment → Cancel → Delete → Confirm | Gone from list and direct link; the attachment's download returns `404`; its `storage_cleanup_jobs` row is `completed` after the job runs |
| US5 Attach | Attach a PNG and a PDF → save → reload → download; try `.exe` renamed `.png`; try 11 MB | Downloads work for the owner; spoofed file → `415`; oversize → `413`; user B → `404` |
| US5 Abandon | Attach a file to a new draft, discard the draft, set the staged row's `expires_at` to the past, run the job | Row and object removed |
| US5 Arabic filename | Attach `تقرير.pdf` | Shown as `تقرير.pdf`; stored at `{user_id}/{id}/file.pdf` |
| US6 Profile | Change display name, upload avatar, reload, remove avatar | Persisted; placeholder after removal |
| US6 Delete account | Settings → type DELETE → confirm → run the job | Signed out; sign-in fails; no rows/objects for that uid remain; audit events recorded |
| US7 Devices | Playwright projects at 375/820/1440 px, light and dark, keyboard-only | Core flows pass; axe reports no serious or critical violations |

## 5. Production deployment (summary)

1. **Supabase** (region **eu-west-1, Ireland**):
   - Create the project and migrate JWT signing keys to asymmetric.
   - Enable Email (confirm email ON) and Google providers; set Site URL and redirect URLs
     (`https://<vercel-domain>/auth/callback`).
   - Confirm that `app` is **not** in the exposed API schemas.
   - Create the `mynotes_api` password once (SQL editor:
     `alter role mynotes_api with password '…'`; store it only in Render).
   - Repeat the same setup for the free test project **`mynotes-test`** (eu-west-1). It holds
     test accounts only.
   - Confirm the backup and PITR options for the plan, and record RPO/RTO in the README
     (research R20).
2. **Migrations**: GitHub Actions → `db-migrate`:
   - push to `mynotes-test`;
   - run pgTAP and the API integration tests there;
   - wait for manual approval;
   - `supabase db push` to production.
   - Before launch, rehearse one restore into `mynotes-test` (R20).
3. **Render** (`render.yaml` blueprint, region **frankfurt**):
   - Web service `mynotes-api` (Docker, health check `/api/v1/ready`).
   - Cron job `mynotes-jobs` (`*/10 * * * *`, `python -m app.jobs.run`).
   - Set the env vars listed in research R18. The secret key and service DB URL go **only** on
     the cron job.
4. **Vercel**:
   - Project root `frontend`, functions region `dub1`.
   - Set the `NEXT_PUBLIC_*` vars; add the Vercel domain to the API's `CORS_ORIGINS`.
5. **Smoke test**: the US1, US2 and US5 rows above against production with a test account, then
   delete that account (US6).
6. **Rollback**:
   - Vercel: "Promote previous deployment".
   - Render: "Rollback" to the previous deploy.
   - Database: forward-fix migration only. Point-in-time recovery is the documented last resort
     (Art. IX.6).
