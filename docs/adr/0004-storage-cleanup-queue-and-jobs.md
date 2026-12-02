# ADR-0004: Trigger-fed storage cleanup queue drained by a Render Cron Job

- **Status**: Accepted (2026-12-02)
- **Context**: Postgres and object storage share no transaction (Art. IV.13). Deletions must
  not leave accessible orphans (Art. V.9), and account deletion must be retryable (Art. IV.12).
- **Decision**:
  - Triggers on `app.note_attachments` (AFTER DELETE) and `app.profiles` (avatar change) insert
    into the durable outbox `app.storage_cleanup_jobs` in the same transaction, recording the
    exact `object_path` and owner `user_id`. Only error codes are stored, never raw error text.
  - The worker re-verifies the `{user_id}/` prefix and deletes only that exact path.
  - The Render Cron Job runs `python -m app.jobs.run` every 10 minutes. Under advisory locks
    it purges expired staged attachments, drains the queue with exponential backoff (a 404
    counts as success), and advances account deletion requests
    (`requested → storage_purged → auth_deleted → completed`).
  - Runs emit structured counters, and privileged actions are written to `app.audit_events`.
- **Consequences**:
  - (+) Cleanup can't be forgotten by application code, and every step is idempotent and
    observable.
  - (−) Objects of deleted notes may exist for up to about 10 minutes. They are unreachable
    because the rows are gone and signed URLs are issued only from rows.
- **Alternatives rejected**:
  - Inline deletes in the request: lost on crash.
  - pg_cron + pg_net: logic split across SQL and HTTP.
