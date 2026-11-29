-- Platform schema: everything that is shared between organisations.
--   organizations   one row per organisation (and the name of its own schema)
--   users           one row per person (one email = one login), across all organisations
--   memberships     which person is in which organisation, with which role (kept in step
--                   automatically from each organisation's own users table)
--   super_admins    people who may use the super admin panel
--   sessions        signed-in browser sessions (the cookie only holds a random token)
--   auth_flows      sign-ins that are in progress (state, PKCE verifier, nonce)
--   audit_log       who did what in the super admin panel and in membership changes
--   tenant_migrations  which schema changes each organisation already has
--
-- Only the API's own database login can read these tables. The "authenticated" and
-- "anon" roles used for requests from the website have no access at all.

create schema if not exists platform;
revoke all on schema platform from public;

create table if not exists platform.users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  email_lower text generated always as (lower(email)) stored,
  full_name text,
  first_name text,
  last_name text,
  status text not null default 'active' check (status in ('active', 'disabled')),
  last_org_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_login_at timestamptz,
  last_seen_at timestamptz
);
create unique index if not exists users_email_lower_key on platform.users (email_lower);
create index if not exists users_last_seen_idx on platform.users (last_seen_at desc);
comment on column platform.users.status is 'disabled = blocked from every organisation (set by a super admin).';

-- The sign-in identities (Cognito user ids) of each person. One person can have several
-- (e.g. email + password and Google), linked by the same verified email address.
create table if not exists platform.user_identities (
  subject text primary key,
  user_id uuid not null references platform.users (id) on delete cascade,
  provider text,
  email_at_link text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now()
);
create index if not exists user_identities_user_idx on platform.user_identities (user_id);

create table if not exists platform.organizations (
  id uuid primary key default gen_random_uuid(),
  slug text not null check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$'),
  name text not null check (length(trim(name)) between 1 and 120),
  schema_name text not null check (schema_name ~ '^org_[a-z0-9_]{1,50}$'),
  status text not null default 'provisioning'
    check (status in ('provisioning', 'active', 'suspended', 'failed', 'deleted')),
  logo_url text,
  error text,
  created_at timestamptz not null default now(),
  created_by text,
  updated_at timestamptz not null default now()
);
create unique index if not exists organizations_slug_key on platform.organizations (slug);
create unique index if not exists organizations_schema_key on platform.organizations (schema_name);
comment on column platform.organizations.status is
  'provisioning = tables being created; active = in use; suspended = nobody can sign in to it; failed = setup failed (retry); deleted = removed.';

create table if not exists platform.memberships (
  user_id uuid not null references platform.users (id) on delete cascade,
  org_id uuid not null references platform.organizations (id) on delete cascade,
  role text not null check (role in ('owner', 'admin', 'user', 'guest')),
  status text not null check (status in ('active', 'invited', 'pending', 'suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, org_id)
);
create index if not exists memberships_org_idx on platform.memberships (org_id);
comment on table platform.memberships is
  'Index of who is in which organisation. Written only by triggers on each organisation''s users table — do not edit by hand.';

create table if not exists platform.super_admins (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  email_lower text generated always as (lower(email)) stored,
  cognito_sub text,
  created_at timestamptz not null default now(),
  created_by text,
  last_login_at timestamptz
);
create unique index if not exists super_admins_email_key on platform.super_admins (email_lower);
create unique index if not exists super_admins_sub_key on platform.super_admins (cognito_sub) where cognito_sub is not null;

create table if not exists platform.sessions (
  id_hash text primary key,
  realm text not null check (realm in ('app', 'admin')),
  user_id uuid references platform.users (id) on delete cascade,
  super_admin_id uuid references platform.super_admins (id) on delete cascade,
  created_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now(),
  last_request_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  ip text,
  user_agent text,
  check ((realm = 'app' and user_id is not null) or (realm = 'admin' and super_admin_id is not null))
);
create index if not exists sessions_user_idx on platform.sessions (user_id) where revoked_at is null;
create index if not exists sessions_admin_idx on platform.sessions (super_admin_id) where revoked_at is null;
create index if not exists sessions_expires_idx on platform.sessions (expires_at);
comment on column platform.sessions.id_hash is 'SHA-256 of the random cookie token. The token itself is never stored.';
comment on column platform.sessions.last_activity_at is 'Last real user activity (clicks, typing, saves). After 15 minutes without activity the session ends.';

create table if not exists platform.auth_flows (
  id_hash text primary key,
  realm text not null check (realm in ('app', 'admin')),
  state text not null,
  nonce text not null,
  code_verifier text not null,
  return_to text,
  created_at timestamptz not null default now()
);
create index if not exists auth_flows_created_idx on platform.auth_flows (created_at);

create table if not exists platform.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_type text not null check (actor_type in ('super_admin', 'user', 'system')),
  actor_id uuid,
  actor_email text,
  org_id uuid,
  action text not null,
  target text,
  details jsonb not null default '{}'::jsonb,
  ip text
);
create index if not exists audit_log_at_idx on platform.audit_log (at desc);
create index if not exists audit_log_org_idx on platform.audit_log (org_id, at desc);

create table if not exists platform.tenant_migrations (
  org_id uuid not null references platform.organizations (id) on delete cascade,
  name text not null,
  applied_at timestamptz not null default now(),
  primary key (org_id, name)
);

-- updated_at bookkeeping
create or replace function platform.touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists users_touch on platform.users;
create trigger users_touch before update on platform.users
  for each row execute function platform.touch_updated_at();
drop trigger if exists organizations_touch on platform.organizations;
create trigger organizations_touch before update on platform.organizations
  for each row execute function platform.touch_updated_at();

-- Membership changes are written to the audit log automatically, whoever makes them
-- (super admin panel, an organisation admin in Team Management, or server code).
create or replace function platform.audit_membership()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  claims jsonb := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
  actor_kind text := coalesce(nullif(current_setting('app.actor_type', true), ''), case when claims ? 'sub' then 'user' else 'system' end);
  actor_uuid uuid := nullif(coalesce(nullif(current_setting('app.actor_id', true), ''), claims ->> 'sub'), '')::uuid;
  actor_mail text := coalesce(nullif(current_setting('app.actor_email', true), ''), claims ->> 'email');
begin
  if tg_op = 'INSERT' then
    insert into platform.audit_log (actor_type, actor_id, actor_email, org_id, action, target, details)
    values (actor_kind, actor_uuid, actor_mail, new.org_id, 'membership.added', new.user_id::text,
            jsonb_build_object('role', new.role, 'status', new.status));
  elsif tg_op = 'UPDATE' then
    if new.role is distinct from old.role or new.status is distinct from old.status then
      insert into platform.audit_log (actor_type, actor_id, actor_email, org_id, action, target, details)
      values (actor_kind, actor_uuid, actor_mail, new.org_id, 'membership.changed', new.user_id::text,
              jsonb_build_object('role', new.role, 'status', new.status, 'old_role', old.role, 'old_status', old.status));
    end if;
  else
    insert into platform.audit_log (actor_type, actor_id, actor_email, org_id, action, target, details)
    values (actor_kind, actor_uuid, actor_mail, old.org_id, 'membership.removed', old.user_id::text,
            jsonb_build_object('role', old.role, 'status', old.status));
  end if;
  return null;
end;
$$;

drop trigger if exists memberships_audit on platform.memberships;
create trigger memberships_audit after insert or update or delete on platform.memberships
  for each row execute function platform.audit_membership();

-- Nothing in this schema is reachable from website requests.
revoke all on all tables in schema platform from public, anon, authenticated, service_role;
revoke all on all functions in schema platform from public, anon, authenticated, service_role;
