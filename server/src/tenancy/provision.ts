/**
 * Creating organisations and managing who is in them (used by the super admin panel and by
 * the Team Management screen through the adminUsers function).
 *
 * An organisation is created in ONE transaction: the platform row, its own schema with every
 * table and rule, and its first owners/admins. If anything fails, nothing is left behind.
 */
import { Actor, Client, ident, transaction } from '../db.ts';
import { applyTenant } from './migrate.ts';
import { HttpError } from '../http.ts';

export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

export type MemberRole = 'owner' | 'admin' | 'user';

export function normaliseEmail(email: unknown): string {
  const e = String(email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(e) || e.length > 254) throw new HttpError(400, 'invalid_email', `Not a valid email address: ${String(email ?? '')}`);
  return e;
}

export function schemaForSlug(slug: string) {
  return `org_${slug.replace(/-/g, '_')}`;
}

async function setActor(c: Client, actor: Actor) {
  await c.query(
    `select set_config('app.actor_type', $1, true), set_config('app.actor_id', $2, true), set_config('app.actor_email', $3, true)`,
    [actor.type, actor.id || '', actor.email || ''],
  );
}

export async function audit(
  c: Client,
  actor: Actor,
  action: string,
  { orgId = null, target = null, details = {}, ip = null }: { orgId?: string | null; target?: string | null; details?: unknown; ip?: string | null } = {},
) {
  await c.query(
    `insert into platform.audit_log (actor_type, actor_id, actor_email, org_id, action, target, details, ip)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [actor.type, actor.id || null, actor.email || null, orgId, action, target, JSON.stringify(details ?? {}), ip],
  );
}

async function upsertPlatformUser(c: Client, email: string, profile: { first_name?: string; last_name?: string } = {}) {
  const first = String(profile.first_name ?? '').trim().slice(0, 100) || null;
  const last = String(profile.last_name ?? '').trim().slice(0, 100) || null;
  const full = [first, last].filter(Boolean).join(' ') || null;
  const { rows } = await c.query(
    `insert into platform.users (email, first_name, last_name, full_name)
     values ($1, $2, $3, $4)
     on conflict (email_lower) do update
       set first_name = coalesce(platform.users.first_name, excluded.first_name),
           last_name = coalesce(platform.users.last_name, excluded.last_name),
           full_name = coalesce(platform.users.full_name, excluded.full_name)
     returning id, email, status, first_name, last_name, full_name`,
    [email, first, last, full],
  );
  return rows[0];
}

export async function orgById(c: Client, orgId: string) {
  const { rows } = await c.query('select * from platform.organizations where id = $1', [orgId]);
  if (!rows[0]) throw new HttpError(404, 'not_found', 'Organisation not found');
  return rows[0];
}

/** Adds (or re-adds) a person to an organisation. Returns the user and whether they were new here. */
export async function addMember(
  c: Client,
  org: { id: string; schema_name: string },
  input: { email: string; role: MemberRole; first_name?: string; last_name?: string },
) {
  const email = normaliseEmail(input.email);
  if (!['owner', 'admin', 'user'].includes(input.role)) throw new HttpError(400, 'invalid_role', 'Role must be owner, admin or user');
  const pu = await upsertPlatformUser(c, email, input);
  const s = ident(org.schema_name);
  const { rows } = await c.query(
    `insert into ${s}.users (id, email, full_name, first_name, last_name, role, is_owner, status)
     values ($1, $2, $3, $4, $5, $6, $7, 'invited')
     on conflict (id) do update
       set role = excluded.role,
           is_owner = excluded.is_owner,
           status = case when ${s}.users.status in ('suspended', 'pending') then 'invited' else ${s}.users.status end
     returning (xmax = 0) as inserted, id, email, role, is_owner, status`,
    [pu.id, pu.email, pu.full_name, pu.first_name, pu.last_name, input.role === 'user' ? 'user' : 'admin', input.role === 'owner'],
  );
  return { user: pu, member: rows[0], created: rows[0].inserted as boolean };
}

export async function createOrganization(
  input: { name: string; slug: string; owners: string[]; admins?: string[] },
  actor: Actor,
  ip: string | null = null,
) {
  const name = String(input.name ?? '').trim();
  const slug = String(input.slug ?? '').trim().toLowerCase();
  if (!name || name.length > 120) throw new HttpError(400, 'invalid_name', 'Enter an organisation name (up to 120 characters)');
  if (!SLUG_RE.test(slug)) {
    throw new HttpError(400, 'invalid_slug', 'Short name: 2–40 lowercase letters, numbers or dashes, not starting or ending with a dash');
  }
  const owners = [...new Set((input.owners || []).map(normaliseEmail))];
  const admins = [...new Set((input.admins || []).map(normaliseEmail))].filter((e) => !owners.includes(e));
  if (!owners.length) throw new HttpError(400, 'owner_required', 'Add at least one owner');

  const started = Date.now();
  return transaction(async (c) => {
    await setActor(c, actor);
    const schema = schemaForSlug(slug);
    const taken = await c.query('select 1 from platform.organizations where slug = $1 or schema_name = $2', [slug, schema]);
    if (taken.rows.length) throw new HttpError(409, 'slug_taken', 'That short name is already used by another organisation');

    const { rows } = await c.query(
      `insert into platform.organizations (slug, name, schema_name, status, created_by)
       values ($1, $2, $3, 'provisioning', $4) returning *`,
      [slug, name, schema, actor.email || null],
    );
    const org = rows[0];
    const files = await applyTenant(c, org.id, schema);
    // The organisation profile the app shows (sidebar, reports): starts with the platform name.
    await c.query(`insert into ${ident(schema)}.app_configs (key, settings) values ('org_profile', jsonb_build_object('name', $1::text))`, [name]);
    await c.query(`update platform.organizations set status = 'active' where id = $1`, [org.id]);

    const members: Awaited<ReturnType<typeof addMember>>[] = [];
    for (const email of owners) members.push(await addMember(c, org, { email, role: 'owner' }));
    for (const email of admins) members.push(await addMember(c, org, { email, role: 'admin' }));

    await audit(c, actor, 'organization.created', {
      orgId: org.id,
      target: slug,
      details: { name, owners, admins, tenant_files: files, ms: Date.now() - started },
      ip,
    });
    return { organization: { ...org, status: 'active' }, members };
  });
}
