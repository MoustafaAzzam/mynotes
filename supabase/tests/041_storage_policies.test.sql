-- T108 — Storage bucket `note-attachments`: private, limited, owner-only reads and deletes, and
-- uploads only for a matching staged attachment row (data-model "Storage"; research R9).
begin;
create extension if not exists pgtap with schema extensions;

select plan(14);

\set user_a '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\''
\set user_b '\'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb\''
\set att_a '\'a1000000-0000-4000-8000-0000000000a1\''
\set att_a2 '\'a1000000-0000-4000-8000-0000000000a2\''
\set path_a '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/a1000000-0000-4000-8000-0000000000a1/report.pdf\''
\set path_a2 '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/a1000000-0000-4000-8000-0000000000a2/report.pdf\''
\set path_free '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/a1000000-0000-4000-8000-0000000000ff/evil.png\''

-- Storage itself refuses direct SQL deletes; allow them here, inside this test's transaction
-- only, so the delete rules (no delete policy at all) can be checked.
select set_config('storage.allow_delete_query', 'true', true);

-- ---------- bucket ----------------------------------------------------------------------------
select is((select public from storage.buckets where id = 'note-attachments'), false,
  'the bucket is private');
select is((select file_size_limit from storage.buckets where id = 'note-attachments'),
  10485760::bigint, 'the bucket limits files to 10 MiB');
select ok(
  (select not ('image/svg+xml' = any(allowed_mime_types))
          and 'application/pdf' = any(allowed_mime_types)
   from storage.buckets where id = 'note-attachments'),
  'the bucket has a type allow-list (no SVG)');

-- ---------- fixtures (as owner): a staged row for path_a; none for path_free -----------------
insert into app.note_attachments (id, user_id, object_path, original_filename, content_type,
                                  size_bytes)
values (:att_a, :user_a, :path_a, 'report.pdf', 'application/pdf', 1000),
       (:att_a2, :user_a, :path_a2, 'report.pdf', 'application/pdf', 1000);
-- Attach the second one, so it is no longer staged.
insert into app.notes (id, user_id, title, content, content_text)
values ('a0000000-0000-4000-8000-00000000000a', :user_a, 'A',
        '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"hi"}]}]}'::jsonb, 'hi');
update app.note_attachments
  set status = 'attached', note_id = 'a0000000-0000-4000-8000-00000000000a', expires_at = null
  where id = :att_a2;

-- ---------- uploads as A ----------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', :user_a, 'role', 'authenticated')::text, true);

select throws_ok(
  format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, %L)',
         'note-attachments', :path_free, :user_a),
  '42501', null, 'a direct upload without a staged row is denied');
select throws_ok(
  format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, %L)',
         'note-attachments', :path_a2, :user_a),
  '42501', null, 'an upload for an attached (no longer staged) row is denied');
select throws_ok(
  format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, %L)',
         'note-attachments',
         :user_b || '/a1000000-0000-4000-8000-0000000000a1/report.pdf', :user_a),
  '42501', null, 'an upload into another user''s folder is denied');
select lives_ok(
  format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, %L)',
         'note-attachments', :path_a, :user_a),
  'an upload for exactly the staged row''s path is allowed');
select is((select count(*)::int from storage.objects where name = :path_a), 1,
  'A can read its own object');

-- ---------- as B ------------------------------------------------------------------------------
select set_config('request.jwt.claims',
  json_build_object('sub', :user_b, 'role', 'authenticated')::text, true);
select is((select count(*)::int from storage.objects where bucket_id = 'note-attachments'), 0,
  'B cannot see A''s objects');
delete from storage.objects where name = :path_a;
update storage.objects set name = :user_b || '/x/stolen.pdf' where name = :path_a;
select throws_ok(
  format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, %L)',
         'note-attachments', :path_a, :user_b),
  '42501', null, 'B cannot upload into A''s staged path');

-- ---------- back to A -------------------------------------------------------------------------
select set_config('request.jwt.claims',
  json_build_object('sub', :user_a, 'role', 'authenticated')::text, true);
select is((select count(*)::int from storage.objects where name = :path_a), 1,
  'B''s delete and rename did not touch A''s object');
update storage.objects set name = :path_free where name = :path_a;
select is((select count(*)::int from storage.objects where name = :path_a), 1,
  'objects are never updated, not even by their owner');
-- US5 review: no delete policy. Otherwise A could delete the checked file and, while its row
-- is still staged, upload unchecked bytes to the same path. Files are deleted only by the
-- cleanup job (service key).
delete from storage.objects where name = :path_a;
select is((select count(*)::int from storage.objects where name = :path_a), 1,
  'not even the owner can delete an object directly');

reset role;
select is((select count(*)::int from storage.objects where bucket_id = 'note-attachments'
           and name like :user_a || '/%'), 1, 'nothing else was stored');

select * from finish();
rollback;
