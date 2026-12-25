"""Background jobs (Render cron `python -m app.jobs.run`; research R10, ADR-0004).

Privileged: uses `SERVICE_DATABASE_URL` and the Supabase secret key. Nothing in `app/core` or
`app/modules` may import this package (tests/unit/test_import_boundaries.py).
"""
