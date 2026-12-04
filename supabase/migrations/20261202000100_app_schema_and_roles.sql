-- T014 — Private application schema, least-privilege API role, shared helpers.
-- research R2 (ADR-0001), R3; data-model "Grants" and "Triggers and functions".

-- Extensions live in Supabase's `extensions` schema.
create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_trgm with schema extensions;

-- ---------------------------------------------------------------------------------------
-- Schema `app`: holds every application table. It is NOT listed in the Data API's exposed
-- schemas (supabase/config.jsonc `api.schemas`), so the browser cannot reach it (Art. III.3).
-- ---------------------------------------------------------------------------------------
create schema if not exists app;

revoke all on schema app from public;
revoke all on schema app from anon;
grant usage on schema app to authenticated;

-- New objects created in `app` grant nothing to anyone by default; every grant is explicit.
alter default privileges in schema app revoke all on tables from public, anon, authenticated;
alter default privileges in schema app revoke all on sequences from public, anon, authenticated;
alter default privileges in schema app revoke execute on functions from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------
-- Role `mynotes_api`: the API's login role (research R2).
--   * NOINHERIT: membership in `authenticated` grants nothing until the request transaction
--     runs `set_config('role', 'authenticated', true)` inside `user_tx`.
--   * No table privileges of its own, no BYPASSRLS, no password here (set per environment:
--     seed.sql locally, SQL editor in hosted projects).
-- ---------------------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'mynotes_api') then
    create role mynotes_api login noinherit nobypassrls nocreatedb nocreaterole;
  end if;
end
$$;

alter role mynotes_api noinherit nobypassrls nocreatedb nocreaterole;
grant authenticated to mynotes_api;

-- Keep the API role out of everything else by default.
revoke all on schema public from mynotes_api;

-- ---------------------------------------------------------------------------------------
-- Helper: maintain updated_at on BEFORE UPDATE (profiles, tags, note_attachments).
-- ---------------------------------------------------------------------------------------
create or replace function app.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function app.touch_updated_at() from public;
