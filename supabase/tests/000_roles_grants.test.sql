-- T018 — roles, grants and profile isolation (data-model "Row Level Security", research R2/R3).
begin;
create extension if not exists pgtap with schema extensions;

select plan(17);

-- Seeded synthetic users (supabase/seed.sql).
\set user_a '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\''
\set user_b '\'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb\''

-- ---------- schema `app` is invisible to anon --------------------------------------------
select ok(not has_schema_privilege('anon', 'app', 'usage'), 'anon has no usage on schema app');
select ok(has_schema_privilege('authenticated', 'app', 'usage'), 'authenticated may use schema app');

-- ---------- mynotes_api is least-privilege ------------------------------------------------
select ok(
  (select not rolinherit and not rolbypassrls and not rolsuper and rolcanlogin
   from pg_roles where rolname = 'mynotes_api'),
  'mynotes_api: login, noinherit, no bypassrls, not superuser');
select ok(pg_has_role('mynotes_api', 'authenticated', 'member'),
  'mynotes_api is a member of authenticated');
select is(
  (select count(*)::int from information_schema.role_table_grants where grantee = 'mynotes_api'),
  0, 'mynotes_api holds no table privileges of its own');
select ok(not has_table_privilege('mynotes_api', 'app.profiles', 'select'),
  'mynotes_api cannot select app.profiles without switching role');

-- ---------- profiles: RLS enabled and forced ----------------------------------------------
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class
   where oid = 'app.profiles'::regclass),
  'app.profiles has RLS enabled and forced');

-- ---------- trigger created profiles for seeded users -------------------------------------
select is(
  (select display_name from app.profiles where id = :user_a), 'User A',
  'handle_new_user created A''s profile with display_name from full_name');

-- ---------- act as user B ------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', :user_b, 'role', 'authenticated')::text, true);

select is((select count(*)::int from app.profiles), 1, 'B sees exactly one profile');
select is((select id from app.profiles), :user_b::uuid, 'the visible profile is B''s own');
select is_empty(format('select 1 from app.profiles where id = %L', :user_a),
  'B cannot select A''s profile');

-- B's update of A's profile matches no rows (RLS hides it).
update app.profiles set display_name = 'hacked' where id = :user_a;
select set_config('request.jwt.claims',
  json_build_object('sub', :user_a, 'role', 'authenticated')::text, true);
select is((select display_name from app.profiles where id = :user_a), 'User A',
  'B''s update did not change A''s profile');

-- B cannot insert a profile row for A.
select set_config('request.jwt.claims',
  json_build_object('sub', :user_b, 'role', 'authenticated')::text, true);
select throws_ok(
  format('insert into app.profiles (id) values (%L)', :user_a),
  '42501', null, 'B cannot insert a profile for A');

-- Ownership is immutable: `id` has no update grant.
select throws_ok(
  format('update app.profiles set id = %L where id = %L', :user_a, :user_b),
  '42501', null, 'profiles.id is not updatable');

-- B can update its own display name.
update app.profiles set display_name = 'Bee' where id = :user_b;
select is((select display_name from app.profiles where id = :user_b), 'Bee',
  'B can update its own display name');

-- Constraint: display_name must be trimmed and 1–80 chars.
select throws_ok(
  format('update app.profiles set display_name = %L where id = %L', '  padded ', :user_b),
  '23514', null, 'display_name must be trimmed');

-- anon cannot read profiles at all.
reset role;
set local role anon;
select throws_ok('select 1 from app.profiles', '42501', null, 'anon cannot read app.profiles');

select * from finish();
rollback;
