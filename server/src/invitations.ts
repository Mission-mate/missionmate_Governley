/**
 * Invitation links.
 *
 * When someone is added to an organisation (by a super admin, or by an owner/admin in the app),
 * they get an email with a link: <APP_ORIGIN>/invite/<token>. The link page shows which
 * organisation it is for and starts sign-in with the invited email filled in. Accepting needs a
 * sign-in with that email address, so a forwarded or leaked link cannot be used by anyone else.
 *
 *  - The token is 256 random bits; only its SHA-256 is stored.
 *  - Links expire after 7 days. Sending a new invitation replaces the old link.
 *  - Removing the person from the organisation makes the link useless.
 */
import { config } from './config.ts';
import type { Client } from './db.ts';
import { one } from './db.ts';
import { randomToken, sha256 } from './auth/oidc.ts';
import { HttpError } from './http.ts';
import { sendMail } from './email.ts';
import { invitationEmail } from './emails/invitation.ts';

export const INVITE_DAYS = 7;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** Invitations an organisation's own admins may send per day (stops the app being used to spam). */
const DAILY_LIMIT_PER_ORG = 200;

export type InviteRole = 'owner' | 'admin' | 'user';
export interface Inviter {
  type: 'super_admin' | 'user' | 'system';
  id?: string | null;
  name?: string | null;
}

export function inviteLink(token: string) {
  return `${config.appOrigin}/invite/${token}`;
}

/** ni*****@gmail.com — enough to recognise your own address, not enough to harvest it. */
export function maskEmail(email: string) {
  const [local, domain] = email.split('@');
  if (!domain) return '***';
  const keep = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${keep}${'*'.repeat(Math.max(3, local.length - keep.length))}@${domain}`;
}

/** Creates a new link for this person in this organisation (any older open link stops working). */
export async function createInvitation(
  c: Client,
  p: { orgId: string; userId: string; email: string; role: InviteRole; inviter: Inviter },
) {
  const recent = await c.query(
    `select 1 from platform.invitations
      where org_id = $1 and user_id = $2 and revoked_at is null and created_at > now() - interval '60 seconds'`,
    [p.orgId, p.userId],
  );
  if (recent.rows.length) {
    throw new HttpError(429, 'invite_too_soon', 'An invitation was just sent to this person. Please wait a minute before sending another one.');
  }
  if (p.inviter.type === 'user') {
    const today = await c.query(
      `select count(*)::int as n from platform.invitations
        where org_id = $1 and invited_by_type = 'user' and created_at > now() - interval '1 day'`,
      [p.orgId],
    );
    if (today.rows[0].n >= DAILY_LIMIT_PER_ORG) {
      throw new HttpError(429, 'invite_limit', 'This organisation has sent a lot of invitations today. Please try again tomorrow.');
    }
  }
  await c.query(
    `update platform.invitations set revoked_at = now()
      where org_id = $1 and user_id = $2 and accepted_at is null and revoked_at is null`,
    [p.orgId, p.userId],
  );
  const token = randomToken(32);
  const { rows } = await c.query(
    `insert into platform.invitations (token_hash, org_id, user_id, email, role, invited_by_type, invited_by_id, invited_by_name, expires_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, now() + make_interval(days => $9))
     returning id, expires_at`,
    [
      await sha256(token),
      p.orgId,
      p.userId,
      p.email,
      p.role,
      p.inviter.type,
      p.inviter.id || null,
      (p.inviter.name || '').slice(0, 120) || null,
      INVITE_DAYS,
    ],
  );
  return { id: rows[0].id as string, token, link: inviteLink(token), expiresAt: new Date(rows[0].expires_at) };
}

/** Emails the link. Returns whether the email provider accepted it (the link works either way). */
export async function sendInvitation(
  invitation: { id: string; link: string; expiresAt: Date },
  p: { to: string; orgName: string; role: InviteRole; inviterName?: string | null },
) {
  const ok = await sendMail(
    invitationEmail({
      to: p.to,
      orgName: p.orgName,
      role: p.role,
      inviterName: p.inviterName || null,
      link: invitation.link,
      expiresAt: invitation.expiresAt,
      testEmail: config.environment !== 'prod',
    }),
  );
  await one(`update platform.invitations set email_sent = $2 where id = $1`, [invitation.id, ok]);
  return ok;
}

/** Create + send in one go; what the API returns to whoever added the person. */
export async function inviteAndSend(
  c: Client,
  p: { orgId: string; orgName: string; userId: string; email: string; role: InviteRole; inviter: Inviter },
) {
  const inv = await createInvitation(c, p);
  return { inv, send: () => sendInvitation(inv, { to: p.email, orgName: p.orgName, role: p.role, inviterName: p.inviter.name }) };
}

export type InviteState = 'valid' | 'accepted' | 'expired' | 'revoked' | 'not_found';

interface InviteRow {
  id: string;
  org_id: string;
  user_id: string;
  email: string;
  role: InviteRole;
  invited_by_name: string | null;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  org_name: string;
  org_status: string;
  member_status: string | null;
}

async function find(token: string): Promise<InviteRow | null> {
  if (!TOKEN_RE.test(token)) return null;
  return await one<InviteRow>(
    `select i.id, i.org_id, i.user_id, i.email, i.role, i.invited_by_name, i.expires_at, i.accepted_at, i.revoked_at,
            o.name as org_name, o.status as org_status, m.status as member_status
       from platform.invitations i
       join platform.organizations o on o.id = i.org_id
       left join platform.memberships m on m.org_id = i.org_id and m.user_id = i.user_id
      where i.token_hash = $1`,
    [await sha256(token)],
  );
}

function stateOf(row: InviteRow | null): InviteState {
  if (!row) return 'not_found';
  if (row.revoked_at || row.org_status !== 'active' || !row.member_status || !['active', 'invited'].includes(row.member_status)) {
    return 'revoked';
  }
  if (row.accepted_at) return 'accepted';
  if (new Date(row.expires_at).getTime() < Date.now()) return 'expired';
  return 'valid';
}

/** What the link page may show: organisation name, role and a masked email. Nothing else. */
export async function describeInvitation(token: string) {
  const row = await find(token);
  const state = stateOf(row);
  if (!row || state === 'not_found' || state === 'revoked') return { state };
  return {
    state,
    organization: { name: row.org_name },
    role: row.role,
    email_hint: maskEmail(row.email),
    invited_by: row.invited_by_name,
    expires_at: row.expires_at,
  };
}

/** For starting sign-in from a link: the invitation, if it can still be used. */
export async function invitationForLogin(token: string) {
  const row = await find(token);
  const state = stateOf(row);
  if (!row || (state !== 'valid' && state !== 'accepted')) return null;
  return { id: row.id, email: row.email };
}

/**
 * After sign-in: the signed-in person must be the invited person (same account, which the
 * sign-in code links by verified email). Returns where to send them.
 */
export async function acceptInvitation(c: Client, invitationId: string, userId: string) {
  const { rows } = await c.query(
    `select i.id, i.org_id, i.user_id, i.expires_at, i.accepted_at, i.revoked_at, o.status as org_status, m.status as member_status
       from platform.invitations i
       join platform.organizations o on o.id = i.org_id
       left join platform.memberships m on m.org_id = i.org_id and m.user_id = i.user_id
      where i.id = $1 for update of i`,
    [invitationId],
  );
  const row = rows[0];
  if (!row) return { ok: false as const, reason: 'revoked' };
  if (row.revoked_at || row.org_status !== 'active' || !['active', 'invited'].includes(row.member_status)) return { ok: false as const, reason: 'revoked' };
  if (row.user_id !== userId) return { ok: false as const, reason: 'wrong_account' };
  if (!row.accepted_at) {
    if (new Date(row.expires_at).getTime() < Date.now()) return { ok: false as const, reason: 'expired' };
    await c.query(`update platform.invitations set accepted_at = now() where id = $1`, [row.id]);
  }
  await c.query(`update platform.users set last_org_id = $2 where id = $1`, [userId, row.org_id]);
  return { ok: true as const, orgId: row.org_id as string };
}
