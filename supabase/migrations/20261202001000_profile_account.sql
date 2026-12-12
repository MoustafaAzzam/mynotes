-- T127 — profiles (avatar), account deletion requests and the `profile-avatars` bucket
-- (data-model "app.profiles", "app.account_deletion_requests", "Storage", "Triggers and
-- functions"; research R10 / ADR-0004, R11; FR-PROFILE-03, FR-PROFILE-06).
--
-- Avatars: the API uploads the new object as the user, then points `avatar_path` at it. A
-- trigger queues the old object for deletion in the same transaction. Before uploading, the API
-- also queues the NEW path, due in an hour (`app.reserve_avatar_upload`): if the API dies
-- between the upload and the update, the object is still removed. The cleanup worker never
-- deletes the object a profile currently uses, so the reservation is harmless once recorded.
-- Storage accepts an avatar upload only for a reserved path.
--
-- Account deletion: the API inserts the user's request row; from then on the API refuses the
-- user's tokens. The cron job advances the request (storage purged → auth user deleted →
-- completed). App rows go with the auth user (ON DELETE CASCADE); the request row keeps only
-- the user id, workflow state and timestamps.

-- ---------------------------------------------------------------------------------------
-- app.profiles: the avatar path has the same exact layout as attachment paths.
-- ---------------------------------------------------------------------------------------
-- Rows written before this rule can only hold paths the API made, which already match.
alter table app.profiles add constraint profiles_avatar_path_slug_chk
  check (avatar_path is null
         or avatar_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$');

create or replace function app.enqueue_avatar_cleanup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.avatar_path is not null and old.avatar_path is distinct from new.avatar_path then
    insert into app.storage_cleanup_jobs (user_id, bucket_id, object_path, reason)
    values (old.id, 'profile-avatars', old.avatar_path, 'avatar_replaced');
  end if;
  return null;
end;
$$;

revoke all on function app.enqueue_avatar_cleanup() from public, anon, authenticated;

create trigger profiles_enqueue_avatar_cleanup
  after update of avatar_path on app.profiles
  for each row execute function app.enqueue_avatar_cleanup();

-- Queue a new avatar object before it is uploaded (see the header). Only for the caller's own
-- folder and the exact path layout; due in an hour, long after the upload request ends.
create or replace function app.reserve_avatar_upload(p_path text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null or p_path is null or left(p_path, 37) <> v_uid::text || '/' then
    raise exception 'not your folder' using errcode = '42501';
  end if;
  if p_path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$' then
    raise exception 'bad avatar path' using errcode = '22023';
  end if;
  insert into app.storage_cleanup_jobs (user_id, bucket_id, object_path, reason, next_attempt_at)
  values (v_uid, 'profile-avatars', p_path, 'avatar_replaced', now() + interval '1 hour');
end;
$$;

revoke all on function app.reserve_avatar_upload(text) from public, anon;
grant execute on function app.reserve_avatar_upload(text) to authenticated;

-- ---------------------------------------------------------------------------------------
-- app.account_deletion_requests
-- ---------------------------------------------------------------------------------------
create table app.account_deletion_requests (
  user_id         uuid primary key,       -- no FK: must survive the auth user's deletion
  status          text not null default 'requested'
    constraint account_deletion_requests_status_chk
      check (status in ('requested', 'storage_purged', 'auth_deleted', 'completed')),
  -- Failed attempts at the current step (reset when the request advances).
  attempt_count   integer not null default 0
    constraint account_deletion_requests_attempts_chk check (attempt_count >= 0),
  next_attempt_at timestamptz not null default now(),
  -- A short code (e.g. AUTH_TIMEOUT), never raw error text.
  last_error_code text null
    constraint account_deletion_requests_error_code_chk
      check (last_error_code ~ '^[A-Z0-9_]{1,40}$'),
  requested_at    timestamptz not null default now(),
  completed_at    timestamptz null,
  constraint account_deletion_requests_completed_chk
    check ((status = 'completed') = (completed_at is not null))
);

comment on table app.account_deletion_requests is
  'One row per account deletion; advanced by the cron job. User id and timestamps only.';

create index account_deletion_requests_status_next_idx
  on app.account_deletion_requests (status, next_attempt_at);

alter table app.account_deletion_requests enable row level security;
alter table app.account_deletion_requests force row level security;

-- The user may request (insert) and see their own row; only the job (service connection)
-- advances it. No update or delete for API users: a request cannot be withdrawn.
create policy account_deletion_requests_select_own on app.account_deletion_requests
  for select to authenticated using (user_id = (select auth.uid()));
create policy account_deletion_requests_insert_own on app.account_deletion_requests
  for insert to authenticated with check (user_id = (select auth.uid()));

grant select on app.account_deletion_requests to authenticated;
grant insert (user_id) on app.account_deletion_requests to authenticated;

-- ---------------------------------------------------------------------------------------
-- Storage bucket `profile-avatars` (mirrored in supabase/config.jsonc).
-- ---------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('profile-avatars', 'profile-avatars', false, 2097152,  -- 2 MiB (AVATAR_MAX_BYTES)
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- Read (signed URLs): only the caller's own folder.
create policy profile_avatars_objects_select_own on storage.objects
  for select to authenticated
  using (
    bucket_id = 'profile-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- Is `p_name` a path the API reserved for the caller's next avatar (and the reservation not
-- yet due)? Users cannot read app.storage_cleanup_jobs, hence security definer. The old
-- avatars queued by the trigger are due at once, so they never count as reservations.
create or replace function app.avatar_upload_reserved(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from app.storage_cleanup_jobs j
    where j.user_id = (select auth.uid())
      and j.bucket_id = 'profile-avatars'
      and j.object_path = p_name
      and j.reason = 'avatar_replaced'
      and j.status = 'pending'
      and j.next_attempt_at > now()
  );
$$;

revoke all on function app.avatar_upload_reserved(text) from public, anon;
grant execute on function app.avatar_upload_reserved(text) to authenticated;

-- Upload: own folder, exact `{user_id}/{uuid}/{ascii slug}` layout, AND a reservation for
-- exactly this path. A direct upload that skipped the API (no reservation, so no checks and no
-- cleanup job) is refused (US6 review). Every stored avatar therefore either becomes the
-- profile's avatar or is deleted by its reservation's job.
create policy profile_avatars_objects_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'profile-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'
    and app.avatar_upload_reserved(name)
  );

-- No update or delete policy (deviation from data-model "Storage", as for note attachments in
-- the US5 review): objects are immutable, and old avatars are deleted only by the cleanup job
-- with the service key. Otherwise a user could delete the checked file and upload unchecked
-- bytes to the same path.
