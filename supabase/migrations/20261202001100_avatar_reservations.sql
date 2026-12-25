-- US6 review — avatar uploads need an explicit, single-use reservation.
--
-- Before: Storage accepted any avatar upload into the user's own folder, so a user's own token
-- could store unchecked files that no job ever removed (round 1). A first fix accepted paths
-- with any pending, not-yet-due `avatar_replaced` job, but that also matched a reservation
-- already used (until it came due) and an old avatar's deletion job in backoff (round 2).
--
-- Now:
-- 1. `app.reserve_avatar_upload` writes its own reason, `avatar_reserved`.
-- 2. A reservation counts only while it is pending, untried and not yet due.
-- 3. When a path becomes the profile's avatar, the trigger makes its reservation due at once:
--    used, it no longer counts. The cleanup worker completes it without deleting anything,
--    because the object is the current avatar.
-- 4. The insert policy on `profile-avatars` requires such a reservation for the exact path.
-- So every stored avatar either becomes the avatar or is deleted by its reservation's job.

alter table app.storage_cleanup_jobs drop constraint storage_cleanup_jobs_reason_chk;
alter table app.storage_cleanup_jobs add constraint storage_cleanup_jobs_reason_chk
  check (reason in ('attachment_deleted', 'avatar_replaced', 'avatar_reserved', 'account_deleted'));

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
  values (v_uid, 'profile-avatars', p_path, 'avatar_reserved', now() + interval '1 hour');
end;
$$;

create or replace function app.enqueue_avatar_cleanup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.avatar_path is not distinct from new.avatar_path then
    return null;
  end if;
  if old.avatar_path is not null then
    insert into app.storage_cleanup_jobs (user_id, bucket_id, object_path, reason)
    values (old.id, 'profile-avatars', old.avatar_path, 'avatar_replaced');
  end if;
  if new.avatar_path is not null then
    -- The reservation is used: due now, it stops allowing uploads (see the header).
    update app.storage_cleanup_jobs
       set next_attempt_at = now()
     where user_id = new.id
       and bucket_id = 'profile-avatars'
       and object_path = new.avatar_path
       and reason = 'avatar_reserved'
       and status = 'pending'
       and next_attempt_at > now();
  end if;
  return null;
end;
$$;

-- Is `p_name` reserved for the caller's next avatar and still unused? Users cannot read
-- app.storage_cleanup_jobs, hence security definer.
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
      and j.reason = 'avatar_reserved'
      and j.status = 'pending'
      and j.attempt_count = 0
      and j.next_attempt_at > now()
  );
$$;

revoke all on function app.avatar_upload_reserved(text) from public, anon;
grant execute on function app.avatar_upload_reserved(text) to authenticated;

drop policy profile_avatars_objects_insert_own on storage.objects;
create policy profile_avatars_objects_insert_own on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'profile-avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'
    and app.avatar_upload_reserved(name)
  );
