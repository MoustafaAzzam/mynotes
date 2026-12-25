-- T087 — app.tags and app.note_tags (data-model "app.tags", "app.note_tags", "Row Level
-- Security"; FR-TAG-01..04, FR-SEC-03).
--
-- `note_tags` carries the owner of both sides, and composite foreign keys point at
-- `(id, user_id)` on notes and tags. The database therefore cannot store a tag of user B on a
-- note of user A, whatever the API does. Deleting a tag or a note removes only its assignments.

create table app.tags (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users (id) on delete cascade,
  name            text not null
    constraint tags_name_chk
      check (char_length(btrim(name)) between 1 and 50 and name ~ '[^[:space:]]'),
  -- Case-insensitive for Latin letters; Arabic has no case and compares as typed. The API
  -- applies NFC and collapses whitespace in `name` before it is stored.
  normalized_name text generated always as
    (lower(regexp_replace(btrim(name), '\s+', ' ', 'g'))) stored,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint tags_user_normalized_name_key unique (user_id, normalized_name),
  -- Target of the composite FK from note_tags (same owner enforced).
  constraint tags_id_user_id_key unique (id, user_id)
);

comment on table app.tags is 'Per-user tags. Names are unique per user, case-insensitively.';

create trigger tags_touch_updated_at
  before update on app.tags
  for each row execute function app.touch_updated_at();

create table app.note_tags (
  note_id    uuid not null,
  tag_id     uuid not null,
  user_id    uuid not null,
  created_at timestamptz not null default now(),
  primary key (note_id, tag_id),
  constraint note_tags_note_fk foreign key (note_id, user_id)
    references app.notes (id, user_id) on delete cascade,
  constraint note_tags_tag_fk foreign key (tag_id, user_id)
    references app.tags (id, user_id) on delete cascade
);

comment on table app.note_tags is
  'Tag assignments. Rows are only inserted and deleted; both sides belong to user_id.';

-- Tag filter and "notes per tag" counts.
create index note_tags_tag_note_idx on app.note_tags (tag_id, note_id);

alter table app.tags enable row level security;
alter table app.tags force row level security;
alter table app.note_tags enable row level security;
alter table app.note_tags force row level security;

create policy tags_select_own on app.tags
  for select to authenticated using (user_id = (select auth.uid()));
create policy tags_insert_own on app.tags
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy tags_update_own on app.tags
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));
create policy tags_delete_own on app.tags
  for delete to authenticated using (user_id = (select auth.uid()));

create policy note_tags_select_own on app.note_tags
  for select to authenticated using (user_id = (select auth.uid()));
create policy note_tags_insert_own on app.note_tags
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy note_tags_delete_own on app.note_tags
  for delete to authenticated using (user_id = (select auth.uid()));

-- Only the name of a tag can change; assignments are never updated (insert/delete only).
grant select, delete on app.tags to authenticated;
grant insert (user_id, name) on app.tags to authenticated;
grant update (name) on app.tags to authenticated;
grant select, insert, delete on app.note_tags to authenticated;
