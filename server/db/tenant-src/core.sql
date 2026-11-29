-- ===========================================================================
-- Organisation core: the users (team member) table and the role helpers that
-- every row level security rule uses. One copy of this lives in each
-- organisation's own schema ({{schema}}), so the rules can only ever look at
-- that organisation's own team list.
-- ===========================================================================

create schema if not exists "{{schema}}";
revoke all on schema "{{schema}}" from public;
grant usage on schema "{{schema}}" to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- users: one row per person in THIS organisation (their role, status and permissions here).
-- id = platform.users.id, so the same person has the same id in every organisation.
-- ---------------------------------------------------------------------------
create table if not exists "{{schema}}".users (
  id uuid primary key references platform.users (id) on delete cascade,
  created_date timestamptz not null default now(),
  updated_date timestamptz not null default now(),
  _extra jsonb not null default '{}'::jsonb,
  email text,
  full_name text,
  phone text,
  theme text,
  first_name text,
  last_name text,
  avatar_url text,
  role text not null default 'user' check (role in ('admin', 'user', 'guest')),
  is_owner boolean not null default false,
  status text not null default 'invited' check (status in ('active', 'invited', 'pending', 'suspended')),
  is_system_admin boolean not null default false,
  last_login timestamptz,
  access_control text not null default 'full',
  permissions jsonb
);

comment on table "{{schema}}".users is 'Team members of this organisation (Base44 entity: User).';
comment on column "{{schema}}".users.role is 'admin | user | guest. admin = administrative access in this organisation.';
comment on column "{{schema}}".users.is_owner is 'Organisation owner. Owners are admins who can also manage other admins. Only a super admin or another owner can change this.';
comment on column "{{schema}}".users.status is 'active | invited | pending | suspended. pending and suspended have no data access.';

create index if not exists users_email_idx on "{{schema}}".users (lower(email));

-- ---------------------------------------------------------------------------
-- Role helpers used by row level security. SECURITY DEFINER so they can read the
-- users table (and the organisation status) without running into its own policies.
-- ---------------------------------------------------------------------------
create or replace function "{{schema}}".current_user_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select u.role from "{{schema}}".users u where u.id = (select auth.uid());
$$;

create or replace function "{{schema}}".is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from "{{schema}}".users u
    where u.id = (select auth.uid()) and u.status in ('active', 'invited') and (u.role = 'admin' or u.is_owner)
  );
$$;

create or replace function "{{schema}}".is_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from "{{schema}}".users u
    where u.id = (select auth.uid()) and u.status in ('active', 'invited') and u.is_owner
  );
$$;

-- A signed-in team member with access: active or invited in THIS organisation, the
-- organisation is active, and the person is not blocked on the platform.
create or replace function "{{schema}}".is_member()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from "{{schema}}".users u
    join platform.users pu on pu.id = u.id
    join platform.organizations o on o.id = '{{org_id}}'::uuid
    where u.id = (select auth.uid())
      and u.status in ('active', 'invited')
      and pu.status = 'active'
      and o.status = 'active'
  );
$$;

revoke all on function "{{schema}}".current_user_role(), "{{schema}}".is_admin(), "{{schema}}".is_owner(), "{{schema}}".is_member() from public;
grant execute on function "{{schema}}".current_user_role(), "{{schema}}".is_admin(), "{{schema}}".is_owner(), "{{schema}}".is_member() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- users: protect admin-only fields and owners.
--  * A normal user may edit their own name, phone, picture and theme only.
--  * Admins may change other people's role, status and permissions, but not owners,
--    and they cannot make anyone an owner.
--  * Owners and server code may do everything, except remove the last active owner.
-- (Not SECURITY DEFINER on purpose: current_user must be the caller's role.)
-- ---------------------------------------------------------------------------
create or replace function "{{schema}}".users_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  -- Website requests run as "authenticated"; everything else is server code
  -- (service_role, or a SECURITY DEFINER helper such as touch_login).
  trusted boolean := current_user not in ('authenticated', 'anon');
  caller_is_owner boolean := "{{schema}}".is_owner();
  caller_is_admin boolean := "{{schema}}".is_admin();
  other_owners int;
begin
  if tg_op = 'DELETE' then
    if old.is_owner and not trusted and not caller_is_owner then
      raise exception 'Only an owner can remove an owner' using errcode = '42501';
    end if;
    if old.is_owner then
      select count(*) into other_owners from "{{schema}}".users
       where is_owner and status in ('active', 'invited') and id <> old.id;
      if other_owners = 0 then
        raise exception 'An organisation must keep at least one owner' using errcode = '23514';
      end if;
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if not trusted then
      raise exception 'Team members are added through the server' using errcode = '42501';
    end if;
    return new;
  end if;

  -- UPDATE
  new.updated_date := now();
  new.id := old.id;
  new.created_date := old.created_date;
  if new._extra is null then new._extra := '{}'::jsonb; end if;

  if not trusted then
    if new.email is distinct from old.email then
      raise exception 'Email is managed by sign-in and cannot be changed here' using errcode = '42501';
    end if;
    if (new.is_owner is distinct from old.is_owner or old.is_owner) and not caller_is_owner
       and (new.role is distinct from old.role or new.status is distinct from old.status
            or new.is_owner is distinct from old.is_owner or new.access_control is distinct from old.access_control
            or new.permissions is distinct from old.permissions or new.is_system_admin is distinct from old.is_system_admin) then
      raise exception 'Only an owner can change an owner' using errcode = '42501';
    end if;
    if not caller_is_admin
       and (new.role is distinct from old.role
            or new.status is distinct from old.status
            or new.is_owner is distinct from old.is_owner
            or new.is_system_admin is distinct from old.is_system_admin
            or new.access_control is distinct from old.access_control
            or new.permissions is distinct from old.permissions) then
      raise exception 'Only an admin can change role, status or access' using errcode = '42501';
    end if;
  end if;

  if old.is_owner and old.status in ('active', 'invited')
     and (not new.is_owner or new.status not in ('active', 'invited')) then
    select count(*) into other_owners from "{{schema}}".users
     where is_owner and status in ('active', 'invited') and id <> old.id;
    if other_owners = 0 then
      raise exception 'An organisation must keep at least one owner' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists users_before_write on "{{schema}}".users;
create trigger users_before_write
  before insert or update or delete on "{{schema}}".users
  for each row execute function "{{schema}}".users_before_write();

-- ---------------------------------------------------------------------------
-- Keep platform.memberships (the "which organisations am I in" index) in step.
-- ---------------------------------------------------------------------------
create or replace function "{{schema}}".sync_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    delete from platform.memberships where user_id = old.id and org_id = '{{org_id}}'::uuid;
    return old;
  end if;
  insert into platform.memberships (user_id, org_id, role, status)
  values (new.id, '{{org_id}}'::uuid, case when new.is_owner then 'owner' else new.role end, new.status)
  on conflict (user_id, org_id) do update
    set role = excluded.role, status = excluded.status, updated_at = now()
    where platform.memberships.role is distinct from excluded.role
       or platform.memberships.status is distinct from excluded.status;
  return new;
end;
$$;

revoke all on function "{{schema}}".sync_membership() from public;

drop trigger if exists users_sync_membership on "{{schema}}".users;
create trigger users_sync_membership
  after insert or update of role, status, is_owner or delete on "{{schema}}".users
  for each row execute function "{{schema}}".sync_membership();

alter table "{{schema}}".users enable row level security;
revoke all on "{{schema}}".users from public, anon;
grant select, update, delete on "{{schema}}".users to authenticated;
grant all on "{{schema}}".users to service_role;

-- Everyone sees their own row; team members see the team; only admins see people waiting for approval.
create policy users_select on "{{schema}}".users
  for select to authenticated
  using (
    (select "{{schema}}".is_member())
    and (id = (select auth.uid()) or status <> 'pending' or (select "{{schema}}".is_admin()))
  );

create policy users_update on "{{schema}}".users
  for update to authenticated
  using ((select "{{schema}}".is_member()) and (id = (select auth.uid()) or (select "{{schema}}".is_admin())))
  with check ((select "{{schema}}".is_member()) and (id = (select auth.uid()) or (select "{{schema}}".is_admin())));

create policy users_delete on "{{schema}}".users
  for delete to authenticated
  using ((select "{{schema}}".is_member()) and (select "{{schema}}".is_admin()) and id <> (select auth.uid()));

create policy users_service on "{{schema}}".users
  for all to service_role using (true) with check (true);

-- ---------------------------------------------------------------------------
-- Called by the server after a person opens this organisation: records last_login
-- and turns an 'invited' member into 'active'.
-- ---------------------------------------------------------------------------
create or replace function "{{schema}}".touch_login()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update "{{schema}}".users
     set last_login = now(),
         status = case when status = 'invited' then 'active' else status end
   where id = (select auth.uid());
end;
$$;

revoke all on function "{{schema}}".touch_login() from public, anon;
grant execute on function "{{schema}}".touch_login() to authenticated;
