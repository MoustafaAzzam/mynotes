-- T100 — app.storage_cleanup_jobs: durable outbox of Storage objects to delete (data-model
-- "app.storage_cleanup_jobs"; research R10 / ADR-0004). Rows are inserted by security-definer
-- triggers in the same transaction that removes the metadata (note_attachments with US5,
-- profiles.avatar_path with US6). Only the cleanup worker (service connection) reads and
-- updates them; API users have no privileges at all.

create table app.storage_cleanup_jobs (
  id              uuid primary key default extensions.gen_random_uuid(),
  user_id         uuid not null,          -- no FK: must survive account deletion
  bucket_id       text not null
    constraint storage_cleanup_jobs_bucket_chk
      check (bucket_id in ('note-attachments', 'profile-avatars')),
  object_path     text not null
    constraint storage_cleanup_jobs_path_chk
      check (object_path like user_id::text || '/%'),
  reason          text not null
    constraint storage_cleanup_jobs_reason_chk
      check (reason in ('attachment_deleted', 'avatar_replaced', 'account_deleted')),
  status          text not null default 'pending'
    constraint storage_cleanup_jobs_status_chk check (status in ('pending', 'completed')),
  attempt_count   integer not null default 0
    constraint storage_cleanup_jobs_attempts_chk check (attempt_count >= 0),
  next_attempt_at timestamptz not null default now(),
  -- A short code (e.g. STORAGE_TIMEOUT), never raw error text.
  last_error_code text null
    constraint storage_cleanup_jobs_error_code_chk check (last_error_code ~ '^[A-Z0-9_]{1,40}$'),
  created_at      timestamptz not null default now(),
  completed_at    timestamptz null,
  constraint storage_cleanup_jobs_completed_chk
    check ((status = 'completed') = (completed_at is not null))
);

comment on table app.storage_cleanup_jobs is
  'Storage objects to delete, fed by triggers; drained by the cleanup worker only.';

create index storage_cleanup_jobs_status_next_idx
  on app.storage_cleanup_jobs (status, next_attempt_at);

alter table app.storage_cleanup_jobs enable row level security;
alter table app.storage_cleanup_jobs force row level security;
-- No policies and no grants: authenticated, anon and mynotes_api cannot see or change it.
revoke all on app.storage_cleanup_jobs from public, anon, authenticated;
