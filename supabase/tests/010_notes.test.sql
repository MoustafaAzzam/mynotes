-- T057 — app.notes constraints, grants and two-user RLS (data-model "app.notes", "Row Level
-- Security"). Runs as the table owner first (constraints), then as users A and B.
begin;
create extension if not exists pgtap with schema extensions;

select plan(30);

\set user_a '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\''
\set user_b '\'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb\''
\set note_a '\'a0000000-0000-4000-8000-00000000000a\''
\set doc '\'{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"hi"}]}]}\''

-- ---------- structure -----------------------------------------------------------------------
select has_table('app', 'notes', 'app.notes exists');
select ok(
  (select relrowsecurity and relforcerowsecurity from pg_class where oid = 'app.notes'::regclass),
  'app.notes has RLS enabled and forced');
select col_is_pk('app', 'notes', 'id', 'notes.id is the primary key');
select ok(
  exists (select 1 from pg_constraint
          where conrelid = 'app.notes'::regclass and contype = 'u'
            and conkey = array[
              (select attnum from pg_attribute where attrelid = 'app.notes'::regclass and attname = 'id'),
              (select attnum from pg_attribute where attrelid = 'app.notes'::regclass and attname = 'user_id')
            ]::smallint[]),
  'unique (id, user_id) exists for composite FKs');
select is(
  (select attgenerated::text from pg_attribute
   where attrelid = 'app.notes'::regclass and attname = 'title_sort'),
  's', 'title_sort is a stored generated column');
select ok(not has_column_privilege('authenticated', 'app.notes', 'user_id', 'update'),
  'authenticated cannot update notes.user_id');
select ok(not has_column_privilege('authenticated', 'app.notes', 'created_at', 'update'),
  'authenticated cannot update notes.created_at');
select ok(has_column_privilege('authenticated', 'app.notes', 'content', 'update'),
  'authenticated can update notes.content');
select ok(not has_table_privilege('anon', 'app.notes', 'select'), 'anon cannot select notes');

-- ---------- constraints (as owner) -----------------------------------------------------------
insert into app.notes (id, user_id, title, content, content_text)
values (:note_a, :user_a, 'A note', :doc::jsonb, 'hi');

select is((select version from app.notes where id = :note_a), 1::bigint, 'version defaults to 1');
select is((select is_pinned from app.notes where id = :note_a), false, 'is_pinned defaults to false');
select is((select title_sort from app.notes where id = :note_a), 'a note', 'title_sort = lower(title)');

select throws_ok(
  format('insert into app.notes (user_id, title, content, content_text) values (%L, %L, %L, %L)',
         :user_a, '   ', :doc, 'x'),
  '23514', null, 'blank title is rejected');
select throws_ok(
  format('insert into app.notes (user_id, title, content, content_text) values (%L, %L, %L, %L)',
         :user_a, repeat('t', 201), :doc, 'x'),
  '23514', null, 'title longer than 200 chars is rejected');
select lives_ok(
  format('insert into app.notes (user_id, title, content, content_text) values (%L, %L, %L, %L)',
         :user_a, repeat('ع', 200), :doc, 'x'),
  '200-char Arabic title is accepted');
select throws_ok(
  format('insert into app.notes (user_id, title, content, content_text) values (%L, %L, %L, %L)',
         :user_a, 't', :doc, E' \n\t'),
  '23514', null, 'blank content_text is rejected');
select throws_ok(
  format('insert into app.notes (user_id, title, content, content_text, color) values (%L, %L, %L, %L, %L)',
         :user_a, 't', :doc, 'x', 'black'),
  '23514', null, 'unknown color is rejected');
select throws_ok(
  format('insert into app.notes (user_id, title, content, content_text, version) values (%L, %L, %L, %L, 0)',
         :user_a, 't', :doc, 'x'),
  '23514', null, 'version must be positive');
select throws_ok(
  format('insert into app.notes (user_id, title, content, content_text) values (%L, %L, %L, %L)',
         :user_a, 't', jsonb_build_object('type', 'doc', 'pad',
           (select string_agg(md5(i::text), '') from generate_series(1, 70000) i)), 'x'),
  '23514', null, 'content larger than the 2 MiB backstop is rejected');

-- ---------- act as user B -------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', :user_b, 'role', 'authenticated')::text, true);

select is_empty(format('select 1 from app.notes where id = %L', :note_a), 'B cannot select A''s note');
select is((select count(*)::int from app.notes), 0, 'B sees no notes at all');

update app.notes set title = 'hacked' where id = :note_a;
delete from app.notes where id = :note_a;

select throws_ok(
  format('insert into app.notes (user_id, title, content, content_text) values (%L, %L, %L, %L)',
         :user_a, 'forged', :doc, 'x'),
  '42501', null, 'B cannot insert a note owned by A');

-- B creates its own note, then tries to give it to A.
select lives_ok(
  format('insert into app.notes (user_id, title, content, content_text) values (%L, %L, %L, %L)',
         :user_b, 'mine', :doc, 'x'),
  'B can insert its own note');
select throws_ok(
  format('update app.notes set user_id = %L where user_id = %L', :user_a, :user_b),
  '42501', null, 'B cannot change user_id (no column grant)');
select is((select count(*)::int from app.notes), 1, 'B sees exactly its own note');

-- ---------- back to A: nothing of A's changed ---------------------------------------------------
select set_config('request.jwt.claims',
  json_build_object('sub', :user_a, 'role', 'authenticated')::text, true);
select is((select title from app.notes where id = :note_a), 'A note', 'B''s update did not change A''s note');
select is((select count(*)::int from app.notes where id = :note_a), 1, 'B''s delete did not remove A''s note');
select is((select count(*)::int from app.notes where user_id = :user_b), 0, 'A cannot see B''s note');

-- A can update and delete its own note.
update app.notes set title = 'renamed', version = version + 1, updated_at = now() where id = :note_a;
select is((select version from app.notes where id = :note_a), 2::bigint, 'A can save its own note');
delete from app.notes where id = :note_a;
select is_empty(format('select 1 from app.notes where id = %L', :note_a), 'A can delete its own note');

select * from finish();
rollback;
