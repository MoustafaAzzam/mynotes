-- T096 — app.storage_cleanup_jobs: the durable outbox the cleanup worker drains (data-model
-- "app.storage_cleanup_jobs"; research R10 / ADR-0004). Worker-only: no access for API users.
begin;
create extension if not exists pgtap with schema extensions;

select plan(16);

\set user_a '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\''
\set user_b '\'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb\''

-- ---------- structure -----------------------------------------------------------------------
select has_table('app', 'storage_cleanup_jobs', 'app.storage_cleanup_jobs exists');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class
   where oid = 'app.storage_cleanup_jobs'::regclass),
  'RLS is enabled and forced');
select is(
  (select count(*)::int from information_schema.role_table_grants
   where table_schema = 'app' and table_name = 'storage_cleanup_jobs'
     and grantee in ('authenticated', 'anon', 'mynotes_api', 'public')),
  0, 'no table privileges for authenticated, anon, mynotes_api or public');
select is(
  (select count(*)::int from information_schema.column_privileges
   where table_schema = 'app' and table_name = 'storage_cleanup_jobs'
     and grantee in ('authenticated', 'anon', 'mynotes_api', 'public')),
  0, 'no column privileges either');
select has_index('app', 'storage_cleanup_jobs', 'storage_cleanup_jobs_status_next_idx',
  'worker polling index (status, next_attempt_at) exists');
select col_not_null('app', 'storage_cleanup_jobs', 'user_id', 'user_id is required');
select col_default_is('app', 'storage_cleanup_jobs', 'status', 'pending',
  'status defaults to pending');
select col_default_is('app', 'storage_cleanup_jobs', 'attempt_count', '0',
  'attempt_count defaults to 0');
select is(
  (select count(*)::int from pg_constraint
   where conrelid = 'app.storage_cleanup_jobs'::regclass and contype = 'f'),
  0, 'no foreign keys: jobs survive account deletion');

-- ---------- constraints (as owner) -----------------------------------------------------------
select lives_ok(
  format($q$insert into app.storage_cleanup_jobs (user_id, bucket_id, object_path, reason)
            values (%L, 'note-attachments', %L, 'attachment_deleted')$q$,
         :user_a, :user_a || '/f1/report.pdf'),
  'a job for an object under its owner''s prefix is accepted');
select throws_ok(
  format($q$insert into app.storage_cleanup_jobs (user_id, bucket_id, object_path, reason)
            values (%L, 'note-attachments', %L, 'attachment_deleted')$q$,
         :user_a, :user_b || '/f1/report.pdf'),
  '23514', null, 'a path under another user''s prefix is rejected');
select throws_ok(
  format($q$insert into app.storage_cleanup_jobs (user_id, bucket_id, object_path, reason)
            values (%L, 'other-bucket', %L, 'attachment_deleted')$q$,
         :user_a, :user_a || '/f1/x'),
  '23514', null, 'only the two app buckets are allowed');
select throws_ok(
  format($q$insert into app.storage_cleanup_jobs (user_id, bucket_id, object_path, reason)
            values (%L, 'note-attachments', %L, 'because')$q$,
         :user_a, :user_a || '/f1/x'),
  '23514', null, 'reason must be one of the documented values');
select throws_ok(
  format($q$insert into app.storage_cleanup_jobs (user_id, bucket_id, object_path, reason, status)
            values (%L, 'note-attachments', %L, 'attachment_deleted', 'failed')$q$,
         :user_a, :user_a || '/f1/x'),
  '23514', null, 'status is pending or completed only');

-- ---------- an API user cannot touch it ------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :user_a)::text, true);
select throws_ok('select * from app.storage_cleanup_jobs', '42501', null,
  'authenticated cannot read the jobs, not even its own');
select throws_ok(
  format($q$insert into app.storage_cleanup_jobs (user_id, bucket_id, object_path, reason)
            values (%L, 'note-attachments', %L, 'attachment_deleted')$q$,
         :user_a, :user_a || '/f1/y'),
  '42501', null, 'authenticated cannot enqueue jobs directly');
reset role;

select * from finish();
rollback;
