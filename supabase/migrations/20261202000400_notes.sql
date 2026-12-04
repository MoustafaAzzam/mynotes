-- T066 — app.notes (data-model "app.notes", "Indexes", "Row Level Security"; research R7, R12).
--
-- `content` and `content_text` are written only by the API's save path, which validates the
-- document against the rich-text allow-list and derives `content_text` from it. `version` and
-- `updated_at` are set explicitly by that save SQL (no trigger): every Save bumps both.

create table app.notes (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  title        text not null
    constraint notes_title_chk
      check (char_length(title) between 1 and 200 and title ~ '[^[:space:]]'),
  content      jsonb not null
    -- The API enforces the 1 MB limit on compact JSON (richtext.MAX_CONTENT_BYTES) and answers
    -- 413. This is only a backstop: jsonb's text form adds spaces and its binary form adds
    -- per-node overhead, so it allows 2 MiB (the request body cap) to never contradict the API.
    constraint notes_content_chk
      check (jsonb_typeof(content) = 'object' and octet_length(content::text) <= 2097152),
  content_text text not null
    -- Not blank: at least one non-whitespace character (tabs and newlines count as blank).
    constraint notes_content_text_chk check (content_text ~ '[^[:space:]]'),
  title_sort   text generated always as (lower(title)) stored,
  color        text null
    constraint notes_color_chk
      check (color in ('red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink')),
  is_pinned    boolean not null default false,
  version      bigint not null default 1
    constraint notes_version_chk check (version > 0),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  -- Target of the composite FKs from note_tags and note_attachments (same owner enforced).
  constraint notes_id_user_id_key unique (id, user_id)
);

comment on table app.notes is
  'Rich-text notes. content = Tiptap/ProseMirror JSON (allow-listed by the API); '
  'content_text = server-derived plain text for search and snippets.';

-- Keyset list indexes. Column directions match the default orderings exactly
-- (`is_pinned desc, <sort> <dir>, id <dir>`), so a LIMIT query reads them in order without a
-- sort. US3 (T090) must keep `id` in the same direction as the sort column and confirm the
-- plans with EXPLAIN for the other sort/order combinations.
create index notes_user_pinned_updated_idx
  on app.notes (user_id, is_pinned desc, updated_at desc, id desc);
create index notes_user_pinned_created_idx
  on app.notes (user_id, is_pinned desc, created_at desc, id desc);
create index notes_user_pinned_title_idx
  on app.notes (user_id, is_pinned desc, title_sort, id);

-- Substring search on title and body, any script (research R12).
create index notes_title_trgm_idx
  on app.notes using gin (title extensions.gin_trgm_ops);
create index notes_content_text_trgm_idx
  on app.notes using gin (content_text extensions.gin_trgm_ops);

alter table app.notes enable row level security;
alter table app.notes force row level security;

create policy notes_select_own on app.notes
  for select to authenticated
  using (user_id = (select auth.uid()));

create policy notes_insert_own on app.notes
  for insert to authenticated
  with check (user_id = (select auth.uid()));

create policy notes_update_own on app.notes
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create policy notes_delete_own on app.notes
  for delete to authenticated
  using (user_id = (select auth.uid()));

-- Ownership and creation time are immutable: no update grant on user_id, id or created_at.
grant select, delete on app.notes to authenticated;
grant insert (user_id, title, content, content_text, color, is_pinned) on app.notes to authenticated;
grant update (title, content, content_text, color, is_pinned, version, updated_at)
  on app.notes to authenticated;
