-- T114 — app.note_attachments (data-model "app.note_attachments", "Triggers and functions",
-- "Row Level Security"; research R9 / ADR-0003, R10 / ADR-0004; FR-ATTACH-01..06).
--
-- An attachment is `staged` (uploaded, not yet saved with a note, expires after 24 h) or
-- `attached` (part of a saved note). The composite foreign key to notes(id, user_id) means an
-- attachment can only ever belong to a note of the same owner. Removing a row, for any reason
-- (removed on save, note deleted, discarded, staged upload expired, account deleted), queues
-- its stored object for deletion in the same transaction.

create table app.note_attachments (
  id                uuid primary key,  -- chosen by the API: the object path contains it
  user_id           uuid not null references auth.users (id) on delete cascade,
  note_id           uuid null,
  bucket_id         text not null default 'note-attachments'
    constraint note_attachments_bucket_chk check (bucket_id = 'note-attachments'),
  object_path       text not null
    constraint note_attachments_object_path_key unique
    -- Bound to its owner and its own id: `{user_id}/{id}/{ascii slug}` (data-model Storage).
    constraint note_attachments_path_owner_chk
      check (object_path like user_id::text || '/' || id::text || '/%')
    constraint note_attachments_path_slug_chk
      check (object_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'),
  original_filename text not null
    constraint note_attachments_filename_chk
      check (octet_length(original_filename) between 1 and 255
             and original_filename !~ '[/\\[:cntrl:]]'),
  content_type      text not null  -- the type sniffed by the API, never the client's claim
    constraint note_attachments_content_type_chk
      check (content_type ~ '^[a-z]+/[a-z0-9.+-]+$'),
  size_bytes        bigint not null
    constraint note_attachments_size_chk check (size_bytes > 0 and size_bytes <= 52428800),
  status            text not null default 'staged'
    constraint note_attachments_status_chk check (status in ('staged', 'attached')),
  expires_at        timestamptz null default (now() + interval '24 hours'),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint note_attachments_state_chk check (
    (status = 'staged' and note_id is null and expires_at is not null)
    or (status = 'attached' and note_id is not null and expires_at is null)
  ),
  constraint note_attachments_note_fk foreign key (note_id, user_id)
    references app.notes (id, user_id) on delete cascade
);

comment on table app.note_attachments is
  'Files uploaded to notes. Staged until saved with a note; deleting a row queues its object.';

create index note_attachments_note_idx on app.note_attachments (note_id);
create index note_attachments_user_status_expires_idx
  on app.note_attachments (user_id, status, expires_at);

create trigger note_attachments_touch_updated_at
  before update on app.note_attachments
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------------------
-- Queue the object for deletion whenever its row goes, in the same transaction. Security
-- definer: API users have no access to app.storage_cleanup_jobs at all.
-- ---------------------------------------------------------------------------------------
create or replace function app.enqueue_attachment_cleanup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into app.storage_cleanup_jobs (user_id, bucket_id, object_path, reason)
  values (old.user_id, old.bucket_id, old.object_path, 'attachment_deleted');
  return old;
end;
$$;

revoke all on function app.enqueue_attachment_cleanup() from public, anon, authenticated;

create trigger note_attachments_enqueue_cleanup
  after delete on app.note_attachments
  for each row execute function app.enqueue_attachment_cleanup();

-- ---------------------------------------------------------------------------------------
-- Row Level Security: owner only, for every operation.
-- ---------------------------------------------------------------------------------------
alter table app.note_attachments enable row level security;
alter table app.note_attachments force row level security;

create policy note_attachments_select_own on app.note_attachments
  for select to authenticated using (user_id = (select auth.uid()));
create policy note_attachments_insert_own on app.note_attachments
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy note_attachments_update_own on app.note_attachments
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy note_attachments_delete_own on app.note_attachments
  for delete to authenticated using (user_id = (select auth.uid()));

-- Only the attach transition changes a row (data-model "Updatable columns").
grant select, delete on app.note_attachments to authenticated;
grant insert (id, user_id, bucket_id, object_path, original_filename, content_type, size_bytes)
  on app.note_attachments to authenticated;
grant update (note_id, status, expires_at) on app.note_attachments to authenticated;
