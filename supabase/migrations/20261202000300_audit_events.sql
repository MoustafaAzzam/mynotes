-- T016 — app.audit_events: privileged and security-relevant actions (data-model
-- "app.audit_events"). Insert-only: no update or delete is granted to anyone but the owner.

create table app.audit_events (
  id              bigint generated always as identity primary key,
  actor           text not null
    constraint audit_events_actor_chk check (actor ~ '^(user|job):.+$'),
  action          text not null
    constraint audit_events_action_chk check (char_length(action) between 1 and 100),
  subject_user_id uuid null,           -- no FK: must survive account deletion
  metadata        jsonb not null default '{}'::jsonb
    constraint audit_events_metadata_chk check (jsonb_typeof(metadata) = 'object'),
  created_at      timestamptz not null default now()
);

comment on table app.audit_events is
  'Audit trail. Metadata must be non-sensitive (counts, ids, bucket names) — never content.';

create index audit_events_subject_created_idx
  on app.audit_events (subject_user_id, created_at desc);

alter table app.audit_events enable row level security;
alter table app.audit_events force row level security;

-- The API may record only its own user's events; it cannot read them back.
create policy audit_events_insert_own on app.audit_events
  for insert to authenticated
  with check (actor = 'user:' || (select auth.uid())::text);

grant insert (actor, action, subject_user_id, metadata) on app.audit_events to authenticated;
