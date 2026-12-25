-- T080 — app.tags / app.note_tags: per-user unique names, same-owner assignments, deletes that
-- remove assignments only, and two-user RLS (data-model "app.tags", "app.note_tags").
begin;
create extension if not exists pgtap with schema extensions;

select plan(26);

\set user_a '\'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\''
\set user_b '\'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb\''
\set note_a '\'a0000000-0000-4000-8000-00000000000a\''
\set note_b '\'b0000000-0000-4000-8000-00000000000b\''
\set tag_a '\'a0000000-0000-4000-8000-0000000000a1\''
\set tag_a2 '\'a0000000-0000-4000-8000-0000000000a2\''
\set tag_b '\'b0000000-0000-4000-8000-0000000000b1\''
\set doc '\'{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"hi"}]}]}\''

-- ---------- structure -----------------------------------------------------------------------
select has_table('app', 'tags', 'app.tags exists');
select has_table('app', 'note_tags', 'app.note_tags exists');
select ok(
  (select bool_and(relrowsecurity and relforcerowsecurity) from pg_class
   where oid in ('app.tags'::regclass, 'app.note_tags'::regclass)),
  'tags and note_tags have RLS enabled and forced');
select ok(not has_column_privilege('authenticated', 'app.tags', 'user_id', 'update'),
  'authenticated cannot update tags.user_id');
select ok(has_column_privilege('authenticated', 'app.tags', 'name', 'update'),
  'authenticated can rename tags');
select ok(not has_table_privilege('authenticated', 'app.note_tags', 'update'),
  'note_tags rows are never updated');
select ok(not has_table_privilege('anon', 'app.tags', 'select'), 'anon cannot select tags');
select has_index('app', 'note_tags', 'note_tags_tag_note_idx', 'tag filter index exists');

-- ---------- fixtures (as owner) ---------------------------------------------------------------
insert into app.notes (id, user_id, title, content, content_text)
values (:note_a, :user_a, 'A note', :doc::jsonb, 'hi'),
       (:note_b, :user_b, 'B note', :doc::jsonb, 'hi');
insert into app.tags (id, user_id, name)
values (:tag_a, :user_a, 'Work Stuff'), (:tag_a2, :user_a, 'عمل'), (:tag_b, :user_b, 'work stuff');

select is((select normalized_name from app.tags where id = :tag_a), 'work stuff',
  'normalized_name is trimmed, collapsed and lowercased');
select throws_ok(
  format('insert into app.tags (user_id, name) values (%L, %L)', :user_a, '  WORK   stuff '),
  '23505', null, 'case and whitespace variants of a name collide for the same user');
select throws_ok(
  format('insert into app.tags (user_id, name) values (%L, %L)', :user_a, 'عمل'),
  '23505', null, 'an Arabic name is unique as typed');
select lives_ok(
  format('insert into app.tags (user_id, name) values (%L, %L)', :user_a, 'عَمَل'),
  'Arabic with diacritics is a different name (plain matching)');
select throws_ok(
  format('insert into app.tags (user_id, name) values (%L, %L)', :user_a, '   '),
  '23514', null, 'a blank name is rejected');
select throws_ok(
  format('insert into app.tags (user_id, name) values (%L, %L)', :user_a, repeat('t', 51)),
  '23514', null, 'a name longer than 50 characters is rejected');

-- Composite FKs: an assignment must join a note and a tag of the same owner.
select throws_ok(
  format('insert into app.note_tags (note_id, tag_id, user_id) values (%L, %L, %L)',
         :note_a, :tag_b, :user_a),
  '23503', null, 'a tag of B cannot be put on a note of A');
select throws_ok(
  format('insert into app.note_tags (note_id, tag_id, user_id) values (%L, %L, %L)',
         :note_a, :tag_b, :user_b),
  '23503', null, 'claiming the note for B does not help');
insert into app.note_tags (note_id, tag_id, user_id)
values (:note_a, :tag_a, :user_a), (:note_a, :tag_a2, :user_a);

-- ---------- act as user B -------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claims',
  json_build_object('sub', :user_b, 'role', 'authenticated')::text, true);

select is((select count(*)::int from app.tags), 1, 'B sees only its own tag');
select is((select count(*)::int from app.note_tags), 0, 'B sees none of A''s assignments');
update app.tags set name = 'hacked' where id = :tag_a;
delete from app.tags where id = :tag_a;
delete from app.note_tags where note_id = :note_a;
select throws_ok(
  format('insert into app.note_tags (note_id, tag_id, user_id) values (%L, %L, %L)',
         :note_a, :tag_a, :user_a),
  '42501', null, 'B cannot insert an assignment owned by A');
select throws_ok(
  format('insert into app.tags (user_id, name) values (%L, %L)', :user_a, 'forged'),
  '42501', null, 'B cannot create a tag for A');

-- ---------- back to A ---------------------------------------------------------------------------
select set_config('request.jwt.claims',
  json_build_object('sub', :user_a, 'role', 'authenticated')::text, true);
select is((select name from app.tags where id = :tag_a), 'Work Stuff', 'B''s update did not rename A''s tag');
select is((select count(*)::int from app.note_tags where note_id = :note_a), 2,
  'B''s deletes did not remove A''s assignments');

update app.tags set name = 'Projects' where id = :tag_a;
select is((select name from app.tags where id = :tag_a), 'Projects', 'A can rename its own tag');

delete from app.tags where id = :tag_a;
select is((select count(*)::int from app.note_tags where note_id = :note_a), 1,
  'deleting a tag removes its assignments');
select is((select count(*)::int from app.notes where id = :note_a), 1,
  'deleting a tag keeps the note');

delete from app.notes where id = :note_a;
select is((select count(*)::int from app.tags where id = :tag_a2), 1,
  'deleting a note keeps its tags (assignments go with the note)');

select * from finish();
rollback;
