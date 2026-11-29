/**
 * Website API (signed-in people):
 *   GET  /api/me                      who am I + my organisations
 *   POST /api/orgs/:id/open           open an organisation (checks membership, marks invited -> active)
 *   GET  /api/org/me                  my team-member record in the current organisation (old auth.me())
 *   POST /api/entities/:entity/:method   data, in the current organisation
 *   POST /api/functions/:name         server functions, in the current organisation
 *
 * "Current organisation" = the X-MM-Org header (each browser tab can have its own). It is
 * checked against the person's memberships on EVERY request, and the database rules check it
 * again for every row.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { asService, asUser, DbUser, one, query } from '../db.ts';
import { errorResponse, HttpError, readJson } from '../http.ts';
import { csrf } from '../security.ts';
import { requireSession } from './auth.ts';
import type { SessionRow } from '../auth/sessions.ts';
import { callEntity } from '../data/entities.ts';
// @ts-ignore shared JavaScript
import { normalizeRecord } from '../../../supabase/functions/_shared/b44/entities.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface OrgContext {
  id: string;
  slug: string;
  name: string;
  schema_name: string;
  logo_url: string | null;
  role: string;
  status: string;
}

async function loadUser(c: Context): Promise<DbUser & { full_name: string | null; status: string }> {
  const s = c.get('session' as never) as SessionRow;
  const u = await one(`select id, email, full_name, first_name, last_name, status from platform.users where id = $1`, [s.user_id]);
  if (!u || u.status !== 'active') throw new HttpError(403, 'account_disabled', 'This account has been disabled.');
  return u;
}

export async function membership(userId: string, orgId: string): Promise<OrgContext | null> {
  if (!UUID.test(orgId)) return null;
  return one<OrgContext>(
    `select o.id, o.slug, o.name, o.schema_name, o.logo_url, m.role, m.status
       from platform.memberships m join platform.organizations o on o.id = m.org_id
      where m.user_id = $1 and m.org_id = $2 and m.status in ('active', 'invited') and o.status = 'active'`,
    [userId, orgId],
  );
}

/** Middleware: the X-MM-Org organisation, only if this person is an active member of it. */
export async function requireOrg(c: Context, next: () => Promise<void>) {
  try {
    const user = await loadUser(c);
    const orgId = c.req.header('x-mm-org') || '';
    if (!orgId) return c.json({ error: 'no_org', message: 'Choose an organisation first.' }, 400);
    const org = await membership(user.id, orgId);
    if (!org) return c.json({ error: 'no_access', message: 'You do not have access to this organisation.' }, 403);
    c.set('user' as never, user as never);
    c.set('org' as never, org as never);
    await next();
  } catch (e) {
    return errorResponse(c, e);
  }
}

export function appRoutes() {
  const r = new Hono();
  r.use('*', csrf('app'), requireSession('app'));

  r.get('/me', async (c) => {
    try {
      const user = await loadUser(c);
      const orgs = await query(
        `select o.id, o.slug, o.name, o.logo_url, m.role, m.status
           from platform.memberships m join platform.organizations o on o.id = m.org_id
          where m.user_id = $1 and m.status in ('active', 'invited') and o.status = 'active'
          order by lower(o.name)`,
        [user.id],
      );
      const last = await one(`select last_org_id from platform.users where id = $1`, [user.id]);
      return c.json({
        user: { id: user.id, email: user.email, full_name: user.full_name, first_name: (user as any).first_name, last_name: (user as any).last_name },
        organizations: orgs,
        last_org_id: orgs.some((o) => o.id === last?.last_org_id) ? last.last_org_id : null,
      });
    } catch (e) {
      return errorResponse(c, e);
    }
  });

  r.post('/orgs/:id/open', async (c) => {
    try {
      const user = await loadUser(c);
      const org = await membership(user.id, c.req.param('id'));
      if (!org) return c.json({ error: 'no_access', message: 'You do not have access to this organisation.' }, 403);
      await asUser(user, org.schema_name, (t) => t.query(`select "${org.schema_name}".touch_login()`));
      // Fill in the name from the sign-in account where this organisation does not have one yet.
      await asService(org.schema_name, (t) =>
        t.query(
          `update "${org.schema_name}".users
              set full_name = coalesce(nullif(full_name, ''), $2), first_name = coalesce(nullif(first_name, ''), $3),
                  last_name = coalesce(nullif(last_name, ''), $4)
            where id = $1 and ($2::text is not null or $3::text is not null)
              and (coalesce(full_name, '') = '' or coalesce(first_name, '') = '')`,
          [user.id, user.full_name, (user as any).first_name, (user as any).last_name],
        ));
      await query(`update platform.users set last_org_id = $2 where id = $1`, [user.id, org.id]);
      const { schema_name: _hidden, ...publicOrg } = org;
      return c.json({ organization: publicOrg });
    } catch (e) {
      return errorResponse(c, e);
    }
  });

  r.get('/org/me', requireOrg, async (c) => {
    try {
      const user = c.get('user' as never) as DbUser;
      const org = c.get('org' as never) as OrgContext;
      const row = await asUser(user, org.schema_name, async (t) =>
        (await t.query(`select * from "${org.schema_name}".users where id = $1`, [user.id])).rows[0]
      );
      if (!row || row.status === 'pending' || row.status === 'suspended') {
        return c.json({ error: 'user_not_registered', message: 'You do not have access to this organisation.' }, 403);
      }
      return c.json({ ...normalizeRecord(row), email: row.email || user.email });
    } catch (e) {
      return errorResponse(c, e);
    }
  });

  r.post('/entities/:entity/:method', requireOrg, async (c) => {
    try {
      const user = c.get('user' as never) as DbUser;
      const org = c.get('org' as never) as OrgContext;
      const body = await readJson<{ args?: unknown[] }>(c, 10_000_000);
      const out = await callEntity(user, org.schema_name, c.req.param('entity'), c.req.param('method'), body.args || []);
      return c.json({ data: out ?? null });
    } catch (e) {
      return errorResponse(c, e);
    }
  });

  return r;
}
