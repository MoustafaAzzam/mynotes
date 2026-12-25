-- T123 — profiles (avatar), account deletion requests and the `profile-avatars` bucket
-- (data-model "app.profiles", "app.account_deletion_requests", "Storage", "Triggers and
-- functions"; research R10, R11).
begin;
create extension if not exists pgtap with schema extensions;

select plan(46);

\set user_a '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\''
\set user_b '\'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb\''
\set av_a1 '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/c1000000-0000-4000-8000-0000000000c1/me.png\''
\set av_a2 '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/c1000000-0000-4000-8000-0000000000c2/me.webp\''
\set av_a3 '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/c1000000-0000-4000-8000-0000000000c3/me.jpg\''
\set av_b1 '\'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/c1000000-0000-4000-8000-0000000000d1/me.png\''

-- Start from known state: no avatar, no jobs, no request for A or B (inside this transaction).
update app.profiles set avatar_path = null where id in (:user_a, :user_b);
delete from app.storage_cleanup_jobs where user_id in (:user_a, :user_b);
delete from app.account_deletion_requests where user_id in (:user_a, :user_b);

create temporary view avatar_jobs as
  select object_path, reason, next_attempt_at from app.storage_cleanup_jobs
  where bucket_id = 'profile-avatars' and user_id in (:user_a, :user_b) and status = 'pending';
grant select on avatar_jobs to authenticated;

-- ---------- app.profiles.avatar_path ---------------------------------------------------------
select throws_ok(
  format('update app.profiles set avatar_path = %L where id = %L', :av_b1, :user_a),
  '23514', null, 'an avatar path under another user''s folder is rejected');
select throws_ok(
  format('update app.profiles set avatar_path = %L where id = %L',
         :user_a || '/me.png', :user_a),
  '23514', null, 'an avatar path must be {user_id}/{uuid}/{ascii slug}');
select throws_ok(
  format('update app.profiles set avatar_path = %L where id = %L',
         :user_a || '/c1000000-0000-4000-8000-0000000000c1/../x.png', :user_a),
  '23514', null, 'an avatar path cannot contain ".." segments');

-- ---------- the avatar cleanup trigger (as owner) --------------------------------------------
update app.profiles set avatar_path = :av_a1 where id = :user_a;
select is((select count(*)::int from avatar_jobs), 0, 'setting a first avatar queues nothing');

update app.profiles set display_name = 'Renamed' where id = :user_a;
update app.profiles set avatar_path = :av_a1 where id = :user_a;
select is((select count(*)::int from avatar_jobs), 0,
  'a name change, or the same avatar again, queues nothing');

update app.profiles set avatar_path = :av_a2 where id = :user_a;
select results_eq(
  'select object_path, reason from avatar_jobs',
  format('values (%L, %L)', :av_a1, 'avatar_replaced'),
  'replacing the avatar queues the old object (reason avatar_replaced)');
select ok((select next_attempt_at <= now() from avatar_jobs where object_path = :av_a1),
  'the replaced object is due at once');

update app.profiles set avatar_path = null where id = :user_a;
select is((select count(*)::int from avatar_jobs where object_path = :av_a2), 1,
  'removing the avatar queues its object');
select has_trigger('app', 'profiles', 'profiles_enqueue_avatar_cleanup',
  'profiles has the avatar cleanup trigger');

-- ---------- app.account_deletion_requests: structure -----------------------------------------
select has_table('app', 'account_deletion_requests', 'app.account_deletion_requests exists');
select col_is_pk('app', 'account_deletion_requests', 'user_id', 'user_id is the primary key');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class
   where oid = 'app.account_deletion_requests'::regclass),
  'RLS is enabled and forced');
select is(
  (select count(*)::int from pg_constraint
   where conrelid = 'app.account_deletion_requests'::regclass and contype = 'f'),
  0, 'no foreign key: the request outlives the auth user');
select col_default_is('app', 'account_deletion_requests', 'status', 'requested',
  'status defaults to requested');
select col_default_is('app', 'account_deletion_requests', 'attempt_count', '0',
  'attempt_count defaults to 0');
select has_index('app', 'account_deletion_requests', 'account_deletion_requests_status_next_idx',
  'worker polling index (status, next_attempt_at) exists');

-- Constraints (as owner).
select throws_ok(
  format($q$insert into app.account_deletion_requests (user_id, status) values (%L, 'gone')$q$,
         '11111111-1111-4111-8111-111111111111'),
  '23514', null, 'status must be one of the workflow states');
select throws_ok(
  format($q$insert into app.account_deletion_requests (user_id, status) values (%L, 'completed')$q$,
         '11111111-1111-4111-8111-111111111111'),
  '23514', null, 'completed requires completed_at (and only completed has it)');
select throws_ok(
  format($q$insert into app.account_deletion_requests (user_id, last_error_code)
            values (%L, 'Storage said: boom')$q$,
         '11111111-1111-4111-8111-111111111111'),
  '23514', null, 'last_error_code is a short code, never raw error text');
select is(
  (select array_agg(column_name::text order by column_name::text)
   from information_schema.columns
   where table_schema = 'app' and table_name = 'account_deletion_requests'),
  array['attempt_count', 'completed_at', 'last_error_code', 'next_attempt_at', 'requested_at',
        'status', 'user_id'],
  'only the user id, workflow state and timestamps are kept (no email, name or content)');

-- ---------- app.account_deletion_requests: as A ----------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', :user_a, 'role', 'authenticated')::text, true);

select throws_ok(
  format('insert into app.account_deletion_requests (user_id) values (%L)', :user_b),
  '42501', null, 'A cannot request the deletion of B''s account');
select throws_ok(
  format($q$insert into app.account_deletion_requests (user_id, status) values (%L, 'completed')$q$,
         :user_a),
  '42501', null, 'A cannot choose the workflow state');
select lives_ok(
  format('insert into app.account_deletion_requests (user_id) values (%L)', :user_a),
  'A can request the deletion of its own account');
select lives_ok(
  format($q$insert into app.account_deletion_requests (user_id) values (%L)
            on conflict (user_id) do nothing$q$, :user_a),
  'a repeated request is a no-op');
select is((select count(*)::int from app.account_deletion_requests), 1,
  'A sees exactly its own request');
select throws_ok(
  $q$update app.account_deletion_requests set status = 'completed'$q$,
  '42501', null, 'A cannot advance its request');
select throws_ok(
  'delete from app.account_deletion_requests',
  '42501', null, 'A cannot withdraw its request');

select set_config('request.jwt.claims',
  json_build_object('sub', :user_b, 'role', 'authenticated')::text, true);
select is((select count(*)::int from app.account_deletion_requests), 0,
  'B cannot see A''s request');

-- ---------- app.reserve_avatar_upload --------------------------------------------------------
-- The API calls it before uploading a new avatar: the object is queued for deletion an hour
-- from now, so it is removed even if the API dies before recording it (the cleanup worker
-- never deletes a profile's current avatar).
select throws_ok(
  format('select app.reserve_avatar_upload(%L)', :av_a3),
  '42501', null, 'B cannot reserve a path in A''s folder');
select set_config('request.jwt.claims',
  json_build_object('sub', :user_a, 'role', 'authenticated')::text, true);
select throws_ok(
  format('select app.reserve_avatar_upload(%L)', :user_a || '/x/../../y.png'),
  '22023', null, 'a reserved path must be {user_id}/{uuid}/{ascii slug}');
select lives_ok(format('select app.reserve_avatar_upload(%L)', :av_a3),
  'A can reserve a path in its own folder');
reset role;
select ok(
  (select next_attempt_at > now() + interval '50 minutes'
   from avatar_jobs where object_path = :av_a3),
  'the reserved object is queued, due in about an hour');
select is((select reason from avatar_jobs where object_path = :av_a3), 'avatar_reserved',
  'a reservation has its own reason, distinct from replaced avatars');

-- ---------- bucket profile-avatars -----------------------------------------------------------
select is((select public from storage.buckets where id = 'profile-avatars'), false,
  'the avatar bucket is private');
select is((select file_size_limit from storage.buckets where id = 'profile-avatars'),
  2097152::bigint, 'the avatar bucket limits files to 2 MiB');
select is(
  (select array_agg(t order by t) from storage.buckets, unnest(allowed_mime_types) t
   where id = 'profile-avatars'),
  array['image/jpeg', 'image/png', 'image/webp'],
  'the avatar bucket accepts JPEG, PNG and WebP only');

select set_config('storage.allow_delete_query', 'true', true);
-- The old avatar's deletion failed once and backs off into the future (round 2 review).
update app.storage_cleanup_jobs
   set attempt_count = 1, next_attempt_at = now() + interval '1 hour'
 where object_path = :av_a1;
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', :user_a, 'role', 'authenticated')::text, true);
select throws_ok(
  format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, %L)',
         'profile-avatars',
         :user_a || '/c1000000-0000-4000-8000-0000000000ee/direct.png', :user_a),
  '42501', null, 'a direct upload to an unreserved path is denied (it skipped the API)');
select throws_ok(
  format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, %L)',
         'profile-avatars', :av_a1, :user_a),
  '42501', null, 'an old avatar queued for deletion is not a reservation, even in backoff');
select lives_ok(
  format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, %L)',
         'profile-avatars', :av_a3, :user_a),
  'A can upload to the path the API reserved');
select throws_ok(
  format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, %L)',
         'profile-avatars', :av_b1, :user_a),
  '42501', null, 'A cannot upload into B''s folder');
select throws_ok(
  format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, %L)',
         'profile-avatars', :user_a || '/flat.png', :user_a),
  '42501', null, 'an upload must use the {user_id}/{uuid}/{slug} layout');
delete from storage.objects where name = :av_a3;
update storage.objects set name = :av_a2 where name = :av_a3;
select is((select count(*)::int from storage.objects where name = :av_a3), 1,
  'not even the owner can delete or rename an avatar object directly');

-- A reservation is single-use: once its path is the avatar, it no longer allows uploads, even
-- after that avatar is replaced and its object deleted (round 2 review).
reset role;
update app.profiles set avatar_path = :av_a3 where id = :user_a;
select ok(
  (select next_attempt_at <= now() from avatar_jobs
   where object_path = :av_a3 and reason = 'avatar_reserved'),
  'once the reserved path is the avatar, its reservation is used up (due now)');
update app.profiles set avatar_path = null where id = :user_a;
delete from storage.objects where name = :av_a3;
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', :user_a, 'role', 'authenticated')::text, true);
select throws_ok(
  format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, %L)',
         'profile-avatars', :av_a3, :user_a),
  '42501', null, 'a used reservation never allows another upload to its path');

select set_config('request.jwt.claims',
  json_build_object('sub', :user_b, 'role', 'authenticated')::text, true);
select is(
  (select count(*)::int from storage.objects where bucket_id = 'profile-avatars'
   and name like :user_a || '/%'),
  0, 'B cannot see A''s avatar objects');
select throws_ok(
  format('select app.enqueue_avatar_cleanup()'),
  '42501', null, 'API users cannot call the trigger function');
reset role;

select * from finish();
rollback;
