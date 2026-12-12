-- Invitation links (emailed when someone is added to an organisation).
--
-- A link only helps the person it was sent to: accepting it still means signing in with that
-- email address. Only a SHA-256 of the token is stored, so a copy of the database cannot be used
-- to accept anything. A new invitation for the same person and organisation replaces the old one.

create table if not exists platform.invitations (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  org_id uuid not null references platform.organizations(id) on delete cascade,
  user_id uuid not null references platform.users(id) on delete cascade,
  email text not null,
  role text not null check (role in ('owner', 'admin', 'user')),
  invited_by_type text not null check (invited_by_type in ('super_admin', 'user', 'system')),
  invited_by_id uuid,
  invited_by_name text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  email_sent boolean
);
create index if not exists invitations_org_user_idx on platform.invitations (org_id, user_id);
create index if not exists invitations_org_created_idx on platform.invitations (org_id, created_at);

-- A sign-in that was started from an invitation link remembers which one.
alter table platform.auth_flows add column if not exists invitation_id uuid;

revoke all on all tables in schema platform from public, anon, authenticated, service_role;
