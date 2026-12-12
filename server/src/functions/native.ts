/**
 * Server functions that work differently on the multi-organisation platform.
 *
 * adminUsers (Team Management):
 *   { action: 'invite', email, role?, first_name?, last_name? }  adds the person to THIS organisation
 *                                                                and emails them. Admins only;
 *                                                                only owners may add owners.
 *   { action: 'delete', user_id }                                removes the person from THIS
 *                                                                organisation (their login and their
 *                                                                other organisations are untouched).
 */
import { asUser, transaction } from '../db.ts';
import { addMember, MemberRole } from '../tenancy/provision.ts';
import { inviteAndSend } from '../invitations.ts';
import { contextOf, createClientFromRequest } from './base44.ts';

type Handler = (req: Request) => Promise<Response>;

const adminUsers: Handler = async (req) => {
  const ctx = contextOf(req);
  if (ctx.kind !== 'user') return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const base44 = createClientFromRequest(req);
  const me = await base44.auth.me().catch(() => null);
  if (!me) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const isOwner = me.is_owner === true;
  if (me.role !== 'admin' && !isOwner) return Response.json({ error: 'Only admins can manage the team' }, { status: 403 });
  const body = await req.json().catch(() => ({}));

  if (body.action === 'invite') {
    const requested = String(body.role || 'user');
    const role: MemberRole = requested === 'owner' ? 'owner' : requested === 'admin' ? 'admin' : 'user';
    if (role === 'owner' && !isOwner) return Response.json({ error: 'Only an owner can add an owner' }, { status: 403 });
    try {
      const res = await transaction(async (c) => {
        await c.query(
          `select set_config('app.actor_type', 'user', true), set_config('app.actor_id', $1, true), set_config('app.actor_email', $2, true)`,
          [ctx.user.id, ctx.user.email],
        );
        // Never touch an existing owner from here unless the caller is an owner.
        const existing = await c.query(
          `select u.is_owner from "${ctx.org.schema_name}".users u join platform.users p on p.id = u.id where p.email_lower = lower($1)`,
          [String(body.email || '')],
        );
        if (existing.rows[0]?.is_owner && !isOwner) throw Object.assign(new Error('Only an owner can change an owner'), { status: 403 });
        const added = await addMember(c, ctx.org, { email: body.email, role, first_name: body.first_name, last_name: body.last_name });
        const invite = await inviteAndSend(c, {
          orgId: ctx.org.id,
          orgName: ctx.org.name,
          userId: added.user.id,
          email: added.user.email,
          role,
          inviter: { type: 'user', id: ctx.user.id, name: me.full_name || me.email },
        });
        return { added, invite };
      });
      const emailSent = await res.invite.send();
      return Response.json({
        ok: true,
        user_id: res.added.user.id,
        already_registered: !res.added.created,
        email_sent: emailSent,
        invite_link: res.invite.inv.link,
      });
    } catch (e) {
      const status = (e as { status?: number }).status || 400;
      return Response.json({ error: (e as Error).message }, { status });
    }
  }

  if (body.action === 'delete') {
    const id = String(body.user_id || '');
    if (!id) return Response.json({ error: 'user_id is required' }, { status: 400 });
    if (id === me.id) return Response.json({ error: 'You cannot remove yourself' }, { status: 400 });
    try {
      // As the signed-in admin: the database rules decide (admins cannot remove owners).
      const n = await asUser(ctx.user, ctx.org.schema_name, async (c) =>
        (await c.query(`delete from "${ctx.org.schema_name}".users where id = $1`, [id])).rowCount
      );
      if (!n) return Response.json({ error: 'This person is not in the organisation' }, { status: 404 });
      return Response.json({ success: true });
    } catch (e) {
      return Response.json({ error: (e as Error).message }, { status: (e as { code?: string }).code === '42501' ? 403 : 400 });
    }
  }

  return Response.json({ error: 'Unknown action' }, { status: 400 });
};

export const nativeFunctions: Record<string, { handler: Handler; public: boolean }> = {
  'admin-users': { handler: adminUsers, public: false },
};
