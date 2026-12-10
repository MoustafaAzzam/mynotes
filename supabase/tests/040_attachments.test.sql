-- T107 — app.note_attachments: state, path and size rules; same-owner notes only; deleting a
-- row (directly or with its note) queues its object; two-user RLS (data-model
-- "app.note_attachments", "Triggers and functions").
begin;
create extension if not exists pgtap with schema extensions;

select plan(34);

\set user_a '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\''
\set user_b '\'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb\''
\set note_a '\'a0000000-0000-4000-8000-00000000000a\''
\set note_b '\'b0000000-0000-4000-8000-00000000000b\''
\set att_a '\'a1000000-0000-4000-8000-0000000000a1\''
\set att_a2 '\'a1000000-0000-4000-8000-0000000000a2\''
\set att_b '\'b1000000-0000-4000-8000-0000000000b1\''
\set doc '\'{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"hi"}]}]}\''

-- Insert one attachment row as the current role; columns not given use their defaults.
create function pg_temp.att(p_id uuid, p_user uuid, p_extra text default '') returns text
language sql as $$
  select format(
    'insert into app.note_attachments (id, user_id, object_path, original_filename, content_type,'
    ' size_bytes%s) values (%L, %L, %L, %L, %L, %s%s)',
    case when p_extra = '' then '' else ', ' || split_part(p_extra, '=', 1) end,
    p_id, p_user, p_user || '/' || p_id || '/report.pdf', 'تقرير.pdf', 'application/pdf', 1000,
    case when p_extra = '' then '' else ', ' || split_part(p_extra, '=', 2) end)
$$;

-- ---------- structure -----------------------------------------------------------------------
select has_table('app', 'note_attachments', 'app.note_attachments exists');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class
   where oid = 'app.note_attachments'::regclass),
  'note_attachments has RLS enabled and forced');
select ok(not has_column_privilege('authenticated', 'app.note_attachments', 'user_id', 'update'),
  'authenticated cannot change the owner');
select ok(not has_column_privilege('authenticated', 'app.note_attachments', 'object_path', 'update'),
  'authenticated cannot move an attachment to another path');
select ok(has_column_privilege('authenticated', 'app.note_attachments', 'status', 'update'),
  'authenticated can attach (status)');
select ok(not has_table_privilege('anon', 'app.note_attachments', 'select'),
  'anon has no access');
select has_index('app', 'note_attachments', 'note_attachments_note_idx', 'note lookup index');
select has_index('app', 'note_attachments', 'note_attachments_user_status_expires_idx',
  'staged-expiry index');
select has_trigger('app', 'note_attachments', 'note_attachments_enqueue_cleanup',
  'AFTER DELETE cleanup trigger exists');

-- ---------- constraints (as owner) ----------------------------------------------------------
insert into app.notes (id, user_id, title, content, content_text)
values (:note_a, :user_a, 'A note', :doc::jsonb, 'hi'),
       (:note_b, :user_b, 'B note', :doc::jsonb, 'hi');

select lives_ok(pg_temp.att(:att_a, :user_a), 'a staged attachment with defaults is valid');
select is((select status from app.note_attachments where id = :att_a), 'staged',
  'new rows are staged');
select ok((select expires_at between now() + interval '23 hours' and now() + interval '25 hours'
           from app.note_attachments where id = :att_a),
  'a staged row expires after 24 hours');
select is((select original_filename from app.note_attachments where id = :att_a), 'تقرير.pdf',
  'the display name keeps Unicode (Arabic)');

select throws_ok(pg_temp.att(:att_a2, :user_a, 'note_id=' || quote_literal(:note_a)),
  '23514', null, 'staged with a note is rejected');
select throws_ok(pg_temp.att(:att_a2, :user_a, 'status=''attached'''),
  '23514', null, 'attached without a note is rejected');
select throws_ok(pg_temp.att(:att_a2, :user_a, 'status=''lost'''),
  '23514', null, 'an unknown status is rejected');
select throws_ok(
  format('insert into app.note_attachments (id, user_id, object_path, original_filename,'
         ' content_type, size_bytes) values (%L, %L, %L, %L, %L, 1)',
         :att_a2, :user_a, :user_b || '/' || :att_a2 || '/x.pdf', 'x.pdf', 'application/pdf'),
  '23514', null, 'a path in another user''s folder is rejected');
select throws_ok(
  format('insert into app.note_attachments (id, user_id, object_path, original_filename,'
         ' content_type, size_bytes) values (%L, %L, %L, %L, %L, 1)',
         :att_a2, :user_a, :user_a || '/' || :att_a || '/x.pdf', 'x.pdf', 'application/pdf'),
  '23514', null, 'a path naming another attachment id is rejected');
select throws_ok(
  format('insert into app.note_attachments (id, user_id, object_path, original_filename,'
         ' content_type, size_bytes) values (%L, %L, %L, %L, %L, 1)',
         :att_a2, :user_a, :user_a || '/' || :att_a2 || '/../x.pdf', 'x.pdf', 'application/pdf'),
  '23514', null, 'a path with extra segments is rejected');
select throws_ok(
  format('insert into app.note_attachments (id, user_id, object_path, original_filename,'
         ' content_type, size_bytes) values (%L, %L, %L, %L, %L, 0)',
         :att_a2, :user_a, :user_a || '/' || :att_a2 || '/x.pdf', 'x.pdf', 'application/pdf'),
  '23514', null, 'an empty file is rejected');
select throws_ok(
  format('insert into app.note_attachments (id, user_id, object_path, original_filename,'
         ' content_type, size_bytes) values (%L, %L, %L, %L, %L, %s)',
         :att_a2, :user_a, :user_a || '/' || :att_a2 || '/x.pdf', 'x.pdf', 'application/pdf',
         52428801),
  '23514', null, 'a size over the 50 MiB hard cap is rejected');
select throws_ok(pg_temp.att(:att_a2, :user_a, 'bucket_id=''profile-avatars'''),
  '23514', null, 'another bucket is rejected');
select throws_ok(
  format('insert into app.note_attachments (id, user_id, object_path, original_filename,'
         ' content_type, size_bytes) values (%L, %L, %L, %L, %L, 1)',
         :att_a2, :user_a, :user_a || '/' || :att_a2 || '/x.pdf', '../x.pdf', 'application/pdf'),
  '23514', null, 'a display name with a path separator is rejected');
select throws_ok(
  format('insert into app.note_attachments (id, user_id, object_path, original_filename,'
         ' content_type, size_bytes) values (%L, %L, %L, %L, %L, 1)',
         :att_a2, :user_a, :user_a || '/' || :att_a2 || '/x.pdf', 'a' || chr(8232) || 'b.pdf',
         'application/pdf'),
  '23514', null, 'a display name with a line separator is rejected (same rule as the API)');

-- Composite FK: attaching to a note of another owner is impossible.
select throws_ok(
  format('update app.note_attachments set status = %L, note_id = %L, expires_at = null'
         ' where id = %L', 'attached', :note_b, :att_a),
  '23503', null, 'an attachment of A cannot be attached to a note of B');

-- ---------- RLS: act as user B --------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', :user_b, 'role', 'authenticated')::text, true);

select is((select count(*)::int from app.note_attachments), 0, 'B sees none of A''s attachments');
update app.note_attachments set status = 'attached', note_id = :note_b, expires_at = null
  where id = :att_a;
delete from app.note_attachments where id = :att_a;
select throws_ok(pg_temp.att(:att_b, :user_a),
  '42501', null, 'B cannot create an attachment owned by A');
select lives_ok(pg_temp.att(:att_b, :user_b), 'B can stage its own attachment');

-- ---------- back to A -----------------------------------------------------------------------
select set_config('request.jwt.claims',
  json_build_object('sub', :user_a, 'role', 'authenticated')::text, true);
select is((select status from app.note_attachments where id = :att_a), 'staged',
  'B''s update and delete did not touch A''s attachment');
update app.note_attachments set status = 'attached', note_id = :note_a, expires_at = null
  where id = :att_a;
select is((select status from app.note_attachments where id = :att_a), 'attached',
  'A can attach its own attachment to its own note');
select lives_ok(pg_temp.att(:att_a2, :user_a), 'A stages a second attachment');
delete from app.note_attachments where id = :att_a2;

-- ---------- cleanup jobs (as owner again) ---------------------------------------------------
reset role;
select results_eq(
  format('select user_id, bucket_id, object_path, reason, status from app.storage_cleanup_jobs'
         ' where object_path = %L', :user_a || '/' || :att_a2 || '/report.pdf'),
  format('values (%L::uuid, %L, %L, %L, %L)', :user_a, 'note-attachments',
         :user_a || '/' || :att_a2 || '/report.pdf', 'attachment_deleted', 'pending'),
  'deleting an attachment queues exactly its object');

delete from app.notes where id = :note_a;
select is((select count(*)::int from app.note_attachments where id = :att_a), 0,
  'deleting a note deletes its attachments');
select is(
  (select count(*)::int from app.storage_cleanup_jobs
   where object_path = :user_a || '/' || :att_a || '/report.pdf'),
  1, 'and queues their objects for cleanup');

select * from finish();
rollback;
