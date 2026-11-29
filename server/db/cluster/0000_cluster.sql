-- Cluster setup: database roles, Supabase-compatible auth helpers and shared functions.
-- Run once per database by the migration runner (as the database owner / RDS master user).
-- Safe to run again.

-- ---------------------------------------------------------------------------
-- Roles used inside a request. Nobody logs in as these; the API's own login
-- role switches to one of them (SET LOCAL ROLE) for each transaction.
--   authenticated  a signed-in person; row level security decides what they see
--   service_role   trusted server code (functions, provisioning); has an "allow all" policy
--   anon           not signed in; has no access to organisation data
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- auth.uid() / auth.jwt() / auth.role(): same names and behaviour as Supabase, so the
-- existing row level security rules work unchanged. They read the claims the API
-- sets for the current transaction with set_config('request.jwt.claims', ..., true).
-- The API builds these claims itself after checking the session; the browser can
-- never set them.
-- ---------------------------------------------------------------------------
create schema if not exists auth;
revoke all on schema auth from public;
grant usage on schema auth to anon, authenticated, service_role;

create or replace function auth.jwt()
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
$$;

create or replace function auth.uid()
returns uuid
language sql
stable
set search_path = ''
as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid;
$$;

create or replace function auth.role()
returns text
language sql
stable
set search_path = ''
as $$
  select nullif(auth.jwt() ->> 'role', '');
$$;

create or replace function auth.email()
returns text
language sql
stable
set search_path = ''
as $$
  select nullif(auth.jwt() ->> 'email', '');
$$;

revoke all on function auth.jwt(), auth.uid(), auth.role(), auth.email() from public;
grant execute on function auth.jwt(), auth.uid(), auth.role(), auth.email() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Functions every organisation schema uses (not organisation specific).
-- ---------------------------------------------------------------------------
create schema if not exists app_shared;
revoke all on schema app_shared from public;
grant usage on schema app_shared to authenticated, service_role;

-- Record ids: 24 hex characters, the same shape Base44 used (some server code checks this).
create or replace function app_shared.new_id()
returns text
language sql
volatile
set search_path = ''
as $$
  select left(replace(gen_random_uuid()::text, '-', ''), 24);
$$;

-- Keeps the Base44 system fields right on every insert / update:
--   created_date, updated_date, created_by (email), created_by_id (user id).
create or replace function app_shared.b44_touch()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.created_date := coalesce(new.created_date, now());
    new.updated_date := now();
    if new.created_by_id is null then
      new.created_by_id := (select auth.uid())::text;
    end if;
    if new.created_by is null then
      new.created_by := (select auth.jwt() ->> 'email');
    end if;
  else
    new.updated_date := now();
    new.created_date := old.created_date;
    new.created_by := old.created_by;
    new.created_by_id := old.created_by_id;
  end if;
  if new._extra is null then
    new._extra := '{}'::jsonb;
  end if;
  return new;
end;
$$;

revoke all on function app_shared.new_id(), app_shared.b44_touch() from public;
grant execute on function app_shared.new_id(), app_shared.b44_touch() to authenticated, service_role;

-- Nobody gets anything in "public" by default.
revoke create on schema public from public;
