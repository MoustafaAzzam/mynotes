-- T015 — app.profiles: one row per auth user (data-model "app.profiles").

create table app.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text null
    constraint profiles_display_name_chk
      check (display_name is null
             or (display_name = btrim(display_name) and char_length(display_name) between 1 and 80)),
  avatar_path  text null
    constraint profiles_avatar_path_chk
      check (avatar_path is null or avatar_path like id::text || '/%'),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

comment on table app.profiles is
  'User profile (display name, avatar object path). Email lives in auth.users only.';

alter table app.profiles enable row level security;
alter table app.profiles force row level security;

-- RLS: a user sees and changes only their own profile. No delete (rows go with auth.users).
create policy profiles_select_own on app.profiles
  for select to authenticated
  using (id = (select auth.uid()));

create policy profiles_insert_own on app.profiles
  for insert to authenticated
  with check (id = (select auth.uid()));

create policy profiles_update_own on app.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

-- Grants: `id` is never updatable (immutable ownership); insert is for the self-heal path.
grant select on app.profiles to authenticated;
grant insert (id, display_name) on app.profiles to authenticated;
grant update (display_name, avatar_path) on app.profiles to authenticated;

create trigger profiles_touch_updated_at
  before update on app.profiles
  for each row execute function app.touch_updated_at();

-- ---------------------------------------------------------------------------------------
-- Create the profile when an auth user is created (idempotent). display_name is seeded from
-- the OAuth `full_name` metadata when present (trimmed, at most 80 characters).
-- ---------------------------------------------------------------------------------------
create or replace function app.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_name text := nullif(btrim(left(coalesce(new.raw_user_meta_data ->> 'full_name', ''), 80)), '');
begin
  insert into app.profiles (id, display_name)
  values (new.id, v_name)
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function app.handle_new_user() from public, anon, authenticated;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function app.handle_new_user();
