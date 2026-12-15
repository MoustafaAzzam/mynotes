-- T115 — the private Storage bucket `note-attachments` and its policies (data-model "Storage";
-- research R9 / ADR-0003; database-spec §6).
--
-- Three guards on every stored file: the API validates and sniffs it, the insert policy below
-- requires a matching staged row in app.note_attachments (so nothing reaches the bucket
-- without passing the API), and the bucket itself limits size and type. Objects are never
-- updated: a new file is a new key. Bucket settings are mirrored in supabase/config.jsonc.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'note-attachments',
  'note-attachments',
  false,
  10485760,  -- 10 MiB, the API limit (ATTACH_MAX_BYTES)
  array[
    'image/jpeg', 'image/png', 'image/gif', 'image/webp',
    'application/pdf', 'text/plain', 'text/markdown', 'text/csv',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  ]
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Read (signed URLs) and delete: only objects in the caller's own top-level folder.
create policy note_attachments_objects_select_own on storage.objects
  for select to authenticated
  using (
    bucket_id = 'note-attachments'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

create policy note_attachments_objects_delete_own on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'note-attachments'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Upload: own folder AND a staged attachment row for exactly this path. A direct upload from
-- the browser (no row, because it skipped the API's checks) is refused.
create policy note_attachments_objects_insert_staged on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'note-attachments'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and exists (
      select 1 from app.note_attachments a
      where a.object_path = name
        and a.user_id = (select auth.uid())
        and a.status = 'staged'
    )
  );

-- No update policy: objects are immutable.
