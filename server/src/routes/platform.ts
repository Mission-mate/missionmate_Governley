/**
 * Super admin API (/api/platform/*) — only with a super admin session from the admin panel.
 *
 * The super admin manages organisations and who is in them. On purpose there is NO endpoint
 * here that reads an organisation's own records (grants, risks, meetings, …): the panel shows
 * counts and people, not the organisations' private data.
 * Every change is written to platform.audit_log.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { Actor, ident, one, query, transaction } from '../db.ts';
import { clientIp, errorResponse, HttpError, readJson } from '../http.ts';
import { csrf } from '../security.ts';
import { requireSession } from './auth.ts';
import type { SessionRow } from '../auth/sessions.ts';
import { revokeAllForSuperAdmin, revokeAllForUser } from '../auth/sessions.ts';
import { addMember, audit, createOrganization, MemberRole, normaliseEmail, orgById } from '../tenancy/provision.ts';
import { inviteAndSend, InviteRole } from '../invitations.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const uuid = (v: string) => {
  if (!UUID.test(v)) throw new HttpError(404, 'not_found', 'Not found');
  return v;
};
const ONLINE_MINUTES = 5;

function actorOf(c: Context): Actor {
  return c.get('admin' as never) as Actor;
}

async function loadAdmin(c: Context, next: () => Promise<void>) {
  const s = c.get('session' as never) as SessionRow;
  const a = await one(`select id, email from platform.super_admins where id = $1`, [s.super_admin_id]);
  if (!a) return c.json({ error: 'unauthenticated' }, 401);
  c.set('admin' as never, { type: 'super_admin', id: a.id, email: a.email } as never);
  await next();
}

const wrap = (fn: (c: Context) => Promise<Response>) => async (c: Context) => {
  try {
    return await fn(c);
  } catch (e) {
    return errorResponse(c, e);
  }
};

export function platformRoutes() {
  const r = new Hono();
  r.use('*', csrf('admin'), requireSession('admin'), loadAdmin);

  r.get('/me', wrap(async (c) => c.json({ admin: actorOf(c) })));

  // ------------------------------------------------------------------ dashboard
  r.get('/stats', wrap(async (c) => {
    const [orgs] = await query(
      `select count(*) filter (where status <> 'deleted')::int as total,
              count(*) filter (where status = 'active')::int as active,
              count(*) filter (where status = 'suspended')::int as suspended,
              count(*) filter (where created_at > date_trunc('month', now()))::int as new_this_month
         from platform.organizations`,
    );
    const [people] = await query(
      `select count(distinct u.id)::int as total,
              count(distinct u.id) filter (where u.created_at > date_trunc('month', now()))::int as new_this_month,
              count(distinct u.id) filter (where u.last_seen_at > now() - interval '30 days')::int as active_30d
         from platform.users u
         join platform.memberships m on m.user_id = u.id`,
    );
    const [online] = await query(
      `select count(distinct s.user_id)::int as n from platform.sessions s
        where s.realm = 'app' and s.revoked_at is null and s.expires_at > now()
          and s.last_request_at > now() - make_interval(mins => $1)`,
      [ONLINE_MINUTES],
    );
    const perOrg = await query(
      `select o.id, o.name, o.slug, o.status, o.created_at,
              count(m.user_id) filter (where m.status in ('active','invited'))::int as members,
              count(m.user_id) filter (where m.role = 'owner' and m.status in ('active','invited'))::int as owners,
              count(m.user_id) filter (where m.role = 'admin' and m.status in ('active','invited'))::int as admins,
              count(distinct s.user_id)::int as online_now,
              max(u.last_seen_at) as last_activity
         from platform.organizations o
         left join platform.memberships m on m.org_id = o.id
         left join platform.users u on u.id = m.user_id
         left join platform.sessions s on s.user_id = m.user_id and s.realm = 'app' and s.revoked_at is null
              and s.expires_at > now() and s.last_request_at > now() - make_interval(mins => $1)
              and m.status in ('active','invited') and u.last_org_id = o.id
        where o.status <> 'deleted'
        group by o.id
        order by lower(o.name)`,
      [ONLINE_MINUTES],
    );
    return c.json({ organizations: orgs, people, online_now: online.n, online_window_minutes: ONLINE_MINUTES, per_org: perOrg });
  }));

  // ------------------------------------------------------------------ organisations
  r.get('/organizations', wrap(async (c) => {
    const search = (c.req.query('search') || '').trim().slice(0, 100);
    const rows = await query(
      `select o.id, o.name, o.slug, o.status, o.created_at, o.created_by,
              count(m.user_id) filter (where m.status in ('active','invited'))::int as members,
              coalesce(string_agg(u.email, ', ' order by u.email) filter (where m.role = 'owner'), '') as owners
         from platform.organizations o
         left join platform.memberships m on m.org_id = o.id
         left join platform.users u on u.id = m.user_id
        where o.status <> 'deleted' and ($1 = '' or o.name ilike '%' || $1 || '%' or o.slug ilike '%' || $1 || '%')
        group by o.id order by lower(o.name)`,
      [search],
    );
    return c.json({ organizations: rows });
  }));

  r.post('/organizations', wrap(async (c) => {
    const body = await readJson(c);
    const actor = actorOf(c);
    const res = await createOrganization(
      { name: body.name, slug: body.slug, owners: [].concat(body.owners || []), admins: [].concat(body.admins || []) },
      actor,
      clientIp(c),
    );
    // One invitation email per owner/admin; the links are also returned, so the super admin can
    // share one by hand if an email does not arrive.
    const invites: { email: string; role: InviteRole; email_sent: boolean; invite_link: string }[] = [];
    for (const m of res.members) {
      const role: InviteRole = m.member.is_owner ? 'owner' : m.member.role === 'admin' ? 'admin' : 'user';
      const { inv, send } = await transaction((t) =>
        inviteAndSend(t, {
          orgId: res.organization.id,
          orgName: res.organization.name,
          userId: m.user.id,
          email: m.user.email,
          role,
          inviter: { type: 'super_admin', id: actor.id },
        })
      );
      invites.push({ email: m.user.email, role, email_sent: await send(), invite_link: inv.link });
    }
    const { schema_name: _s, ...org } = res.organization;
    return c.json({ organization: org, invites }, 201);
  }));

  r.get('/organizations/:id', wrap(async (c) => {
    const id = uuid(c.req.param('id'));
    const org = await one(`select id, name, slug, status, logo_url, created_at, created_by, updated_at from platform.organizations where id = $1`, [id]);
    if (!org) throw new HttpError(404, 'not_found', 'Organisation not found');
    const members = await query(
      `select u.id, u.email, u.full_name, u.status as account_status, u.last_seen_at, u.last_login_at, m.role, m.status, m.created_at
         from platform.memberships m join platform.users u on u.id = m.user_id
        where m.org_id = $1
        order by case m.role when 'owner' then 0 when 'admin' then 1 else 2 end, lower(u.email)`,
      [id],
    );
    const auditRows = await query(
      `select id, at, actor_type, actor_email, action, target, details from platform.audit_log where org_id = $1 order by at desc limit 50`,
      [id],
    );
    return c.json({ organization: org, members, audit: auditRows });
  }));

  r.patch('/organizations/:id', wrap(async (c) => {
    const id = uuid(c.req.param('id'));
    const body = await readJson(c);
    const actor = actorOf(c);
    return await transaction(async (t) => {
      const org = await orgById(t, id);
      const changes: Record<string, unknown> = {};
      if (body.name !== undefined) {
        const name = String(body.name).trim();
        if (!name || name.length > 120) throw new HttpError(400, 'invalid_name', 'Enter an organisation name (up to 120 characters)');
        changes.name = name;
      }
      if (body.status !== undefined) {
        if (!['active', 'suspended'].includes(body.status)) throw new HttpError(400, 'invalid_status', 'Status must be active or suspended');
        if (!['active', 'suspended'].includes(org.status)) throw new HttpError(409, 'bad_state', `The organisation is ${org.status}`);
        changes.status = body.status;
      }
      if (!Object.keys(changes).length) return c.json({ organization: org });
      const { rows } = await t.query(
        `update platform.organizations set name = coalesce($2, name), status = coalesce($3, status) where id = $1
         returning id, name, slug, status, logo_url, created_at, updated_at`,
        [id, changes.name ?? null, changes.status ?? null],
      );
      await audit(t, actor, changes.status === 'suspended' ? 'organization.suspended' : changes.status === 'active' ? 'organization.activated' : 'organization.updated', {
        orgId: id,
        target: org.slug,
        details: changes,
        ip: clientIp(c),
      });
      return c.json({ organization: rows[0] });
    });
  }));

  // ------------------------------------------------------------------ members
  r.post('/organizations/:id/members', wrap(async (c) => {
    const id = uuid(c.req.param('id'));
    const body = await readJson(c);
    const actor = actorOf(c);
    const role = String(body.role || 'user') as MemberRole;
    const res = await transaction(async (t) => {
      await t.query(`select set_config('app.actor_type', 'super_admin', true), set_config('app.actor_id', $1, true), set_config('app.actor_email', $2, true)`, [actor.id, actor.email]);
      const org = await orgById(t, id);
      if (org.status !== 'active' && org.status !== 'suspended') throw new HttpError(409, 'bad_state', `The organisation is ${org.status}`);
      const added = await addMember(t, org, { email: body.email, role, first_name: body.first_name, last_name: body.last_name });
      const invite = await inviteAndSend(t, {
        orgId: org.id,
        orgName: org.name,
        userId: added.user.id,
        email: added.user.email,
        role: role === 'owner' ? 'owner' : role === 'admin' ? 'admin' : 'user',
        inviter: { type: 'super_admin', id: actor.id },
      });
      return { org, added, invite };
    });
    const emailSent = await res.invite.send();
    return c.json({
      member: { id: res.added.user.id, email: res.added.user.email, role, status: res.added.member.status },
      email_sent: emailSent,
      invite_link: res.invite.inv.link,
    }, 201);
  }));

  // A new invitation link + email for someone who has not joined yet (the old link stops working).
  r.post('/organizations/:id/members/:userId/resend', wrap(async (c) => {
    const id = uuid(c.req.param('id'));
    const userId = uuid(c.req.param('userId'));
    const actor = actorOf(c);
    const res = await transaction(async (t) => {
      const org = await orgById(t, id);
      if (org.status !== 'active') throw new HttpError(409, 'bad_state', 'Invitations can only be sent for an active organisation');
      const { rows } = await t.query(
        `select m.role, m.status, u.email from platform.memberships m join platform.users u on u.id = m.user_id
          where m.org_id = $1 and m.user_id = $2`,
        [id, userId],
      );
      const m = rows[0];
      if (!m) throw new HttpError(404, 'not_found', 'This person is not in the organisation');
      if (m.status !== 'invited') throw new HttpError(409, 'already_joined', 'This person has already joined the organisation');
      const invite = await inviteAndSend(t, {
        orgId: org.id,
        orgName: org.name,
        userId,
        email: m.email,
        role: m.role === 'owner' ? 'owner' : m.role === 'admin' ? 'admin' : 'user',
        inviter: { type: 'super_admin', id: actor.id },
      });
      await audit(t, actor, 'invitation.resent', { orgId: id, target: m.email, ip: clientIp(c) });
      return invite;
    });
    return c.json({ email_sent: await res.send(), invite_link: res.inv.link });
  }));

  r.patch('/organizations/:id/members/:userId', wrap(async (c) => {
    const id = uuid(c.req.param('id'));
    const userId = uuid(c.req.param('userId'));
    const body = await readJson(c);
    const actor = actorOf(c);
    return await transaction(async (t) => {
      await t.query(`select set_config('app.actor_type', 'super_admin', true), set_config('app.actor_id', $1, true), set_config('app.actor_email', $2, true)`, [actor.id, actor.email]);
      const org = await orgById(t, id);
      const s = ident(org.schema_name);
      const sets: string[] = [];
      const params: unknown[] = [userId];
      if (body.role !== undefined) {
        if (!['owner', 'admin', 'user'].includes(body.role)) throw new HttpError(400, 'invalid_role', 'Role must be owner, admin or user');
        params.push(body.role === 'user' ? 'user' : 'admin');
        sets.push(`role = $${params.length}`);
        params.push(body.role === 'owner');
        sets.push(`is_owner = $${params.length}`);
      }
      if (body.status !== undefined) {
        if (!['active', 'suspended'].includes(body.status)) throw new HttpError(400, 'invalid_status', 'Status must be active or suspended');
        params.push(body.status);
        sets.push(`status = $${params.length}`);
      }
      if (!sets.length) throw new HttpError(400, 'nothing_to_change', 'Nothing to change');
      const { rows } = await t.query(`update ${s}.users set ${sets.join(', ')} where id = $1 returning id, role, is_owner, status`, params);
      if (!rows[0]) throw new HttpError(404, 'not_found', 'This person is not in the organisation');
      return c.json({ member: { id: rows[0].id, role: rows[0].is_owner ? 'owner' : rows[0].role, status: rows[0].status } });
    });
  }));

  r.delete('/organizations/:id/members/:userId', wrap(async (c) => {
    const id = uuid(c.req.param('id'));
    const userId = uuid(c.req.param('userId'));
    const actor = actorOf(c);
    return await transaction(async (t) => {
      await t.query(`select set_config('app.actor_type', 'super_admin', true), set_config('app.actor_id', $1, true), set_config('app.actor_email', $2, true)`, [actor.id, actor.email]);
      const org = await orgById(t, id);
      const { rowCount } = await t.query(`delete from ${ident(org.schema_name)}.users where id = $1`, [userId]);
      if (!rowCount) throw new HttpError(404, 'not_found', 'This person is not in the organisation');
      return c.json({ ok: true });
    });
  }));

  // ------------------------------------------------------------------ people
  r.get('/people', wrap(async (c) => {
    const search = (c.req.query('search') || '').trim().toLowerCase().slice(0, 254);
    if (search.length < 2) return c.json({ people: [] });
    const rows = await query(
      `select u.id, u.email, u.full_name, u.status, u.created_at, u.last_login_at, u.last_seen_at,
              coalesce(json_agg(json_build_object('org_id', o.id, 'org_name', o.name, 'org_slug', o.slug, 'role', m.role, 'status', m.status)
                       order by lower(o.name)) filter (where o.id is not null), '[]') as organizations
         from platform.users u
         left join platform.memberships m on m.user_id = u.id
         left join platform.organizations o on o.id = m.org_id and o.status <> 'deleted'
        where u.email_lower like '%' || $1 || '%' or lower(coalesce(u.full_name, '')) like '%' || $1 || '%'
        group by u.id order by u.email_lower limit 50`,
      [search],
    );
    return c.json({ people: rows });
  }));

  r.patch('/people/:id', wrap(async (c) => {
    const id = uuid(c.req.param('id'));
    const body = await readJson(c);
    if (!['active', 'disabled'].includes(body.status)) throw new HttpError(400, 'invalid_status', 'Status must be active or disabled');
    const actor = actorOf(c);
    const res = await transaction(async (t) => {
      const { rows } = await t.query(`update platform.users set status = $2 where id = $1 returning id, email, status`, [id, body.status]);
      if (!rows[0]) throw new HttpError(404, 'not_found', 'Person not found');
      await audit(t, actor, body.status === 'disabled' ? 'person.disabled' : 'person.enabled', { target: rows[0].email, ip: clientIp(c) });
      return rows[0];
    });
    if (body.status === 'disabled') await revokeAllForUser(id); // signed out everywhere, now
    return c.json({ person: res });
  }));

  // ------------------------------------------------------------------ audit + super admins
  r.get('/audit', wrap(async (c) => {
    const orgId = c.req.query('org_id');
    const limit = Math.min(Math.max(Number(c.req.query('limit')) || 100, 1), 500);
    const before = Number(c.req.query('before')) || null;
    const rows = await query(
      `select a.id, a.at, a.actor_type, a.actor_email, a.org_id, o.name as org_name, a.action, a.target, a.details, a.ip
         from platform.audit_log a left join platform.organizations o on o.id = a.org_id
        where ($1::uuid is null or a.org_id = $1) and ($2::bigint is null or a.id < $2)
        order by a.id desc limit $3`,
      [orgId && UUID.test(orgId) ? orgId : null, before, limit],
    );
    return c.json({ audit: rows });
  }));

  r.get('/super-admins', wrap(async (c) => {
    return c.json({ super_admins: await query(`select id, email, created_at, created_by, last_login_at from platform.super_admins order by email_lower`) });
  }));

  r.post('/super-admins', wrap(async (c) => {
    const body = await readJson(c);
    const email = normaliseEmail(body.email);
    const actor = actorOf(c);
    const row = await transaction(async (t) => {
      const { rows } = await t.query(
        `insert into platform.super_admins (email, created_by) values ($1, $2) on conflict (email_lower) do nothing returning id, email, created_at`,
        [email, actor.email],
      );
      if (!rows[0]) throw new HttpError(409, 'exists', 'This person is already a super admin');
      await audit(t, actor, 'super_admin.added', { target: email, ip: clientIp(c) });
      return rows[0];
    });
    return c.json({ super_admin: row }, 201);
  }));

  r.delete('/super-admins/:id', wrap(async (c) => {
    const id = uuid(c.req.param('id'));
    const actor = actorOf(c);
    if (id === actor.id) throw new HttpError(400, 'self', 'You cannot remove yourself');
    await transaction(async (t) => {
      const { rows } = await t.query(`delete from platform.super_admins where id = $1 returning email`, [id]);
      if (!rows[0]) throw new HttpError(404, 'not_found', 'Not found');
      await audit(t, actor, 'super_admin.removed', { target: rows[0].email, ip: clientIp(c) });
    });
    await revokeAllForSuperAdmin(id);
    return c.json({ ok: true });
  }));

  return r;
}
