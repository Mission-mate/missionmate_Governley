/**
 * Sign-in, sign-out and session status, for the website ("app") and the super admin panel ("admin").
 * The two use different Cognito user pools, different cookies and different URLs, so a session
 * for one can never be used on the other.
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { config, cookieNames, originFor, Realm } from '../config.ts';
import { one, query, transaction } from '../db.ts';
import { clientIp, errorResponse, HttpError } from '../http.ts';
import { authorizeUrl, finishLogin, logoutUrl, randomToken, sha256, trustedEmailProvider, VerifiedLogin } from '../auth/oidc.ts';
import { checkSession, clearCookie, createSession, readCookie, recordActivity, revokeSession, setCookie } from '../auth/sessions.ts';
import { csrf, rateLimit, safeReturnTo } from '../security.ts';
import { audit } from '../tenancy/provision.ts';
import { acceptInvitation, invitationForLogin } from '../invitations.ts';

const loginPage = (realm: Realm, error: string) => `${originFor(realm)}/login?error=${encodeURIComponent(error)}`;

/** Website sign-in: find (or create) the person by their verified email. */
async function resolveAppUser(login: VerifiedLogin): Promise<string> {
  return transaction(async (c) => {
    const known = await c.query(
      `select u.id, u.status from platform.user_identities i join platform.users u on u.id = i.user_id where i.subject = $1`,
      [login.subject],
    );
    let user = known.rows[0];
    if (!user) {
      // A new sign-in identity: link it to the person with this email — only when the email is verified.
      if (!login.emailVerified && !trustedEmailProvider(login.provider)) {
        throw new HttpError(403, 'email_not_verified', 'Please verify your email address first, then sign in again.');
      }
      const full = login.name || [login.givenName, login.familyName].filter(Boolean).join(' ') || null;
      const { rows } = await c.query(
        `insert into platform.users (email, first_name, last_name, full_name)
         values ($1, $2, $3, $4)
         on conflict (email_lower) do update set email = platform.users.email
         returning id, status`,
        [login.email, login.givenName, login.familyName, full],
      );
      user = rows[0];
      await c.query(
        `insert into platform.user_identities (subject, user_id, provider, email_at_link) values ($1, $2, $3, $4)`,
        [login.subject, user.id, login.provider, login.email],
      );
      await c.query(
        `insert into platform.audit_log (actor_type, actor_id, actor_email, action, details)
         values ('user', $1, $2, 'identity.linked', $3)`,
        [user.id, login.email, JSON.stringify({ provider: login.provider || 'cognito' })],
      );
    } else {
      await c.query(`update platform.user_identities set last_used_at = now() where subject = $1`, [login.subject]);
    }
    if (user.status !== 'active') throw new HttpError(403, 'account_disabled', 'This account has been disabled. Contact your administrator.');
    await c.query(
      `update platform.users
          set last_login_at = now(), last_seen_at = now(),
              first_name = coalesce(first_name, $2), last_name = coalesce(last_name, $3),
              full_name = coalesce(full_name, $4)
        where id = $1`,
      [user.id, login.givenName, login.familyName, login.name || [login.givenName, login.familyName].filter(Boolean).join(' ') || null],
    );
    return user.id as string;
  });
}

/** Super admin sign-in: only people already on the super admin list, by verified email. */
async function resolveSuperAdmin(login: VerifiedLogin): Promise<string> {
  if (!login.emailVerified) throw new HttpError(403, 'email_not_verified', 'Please verify your email address first.');
  const sa = await one(`select id, cognito_sub from platform.super_admins where email_lower = $1`, [login.email]);
  if (!sa) throw new HttpError(403, 'not_super_admin', 'This account is not a super admin.');
  if (sa.cognito_sub && sa.cognito_sub !== login.subject) {
    throw new HttpError(403, 'identity_mismatch', 'This super admin is linked to a different sign-in account.');
  }
  await query(`update platform.super_admins set cognito_sub = $2, last_login_at = now() where id = $1`, [sa.id, login.subject]);
  return sa.id;
}

export function authRoutes(realm: Realm) {
  const r = new Hono();
  const names = cookieNames[realm];

  // Start sign-in: remember state + PKCE verifier + nonce on the server, tied to this browser by a cookie.
  r.get('/login', rateLimit(`${realm}-login`, 30, 60_000), async (c) => {
    try {
      let hint = c.req.query('login_hint');
      // Started from an invitation link: fill in the invited email and remember the invitation.
      let invitationId: string | null = null;
      const inviteToken = realm === 'app' ? c.req.query('invite') : undefined;
      if (inviteToken) {
        const inv = await invitationForLogin(inviteToken);
        // Expired, replaced or removed: the invitation page explains what happened.
        if (!inv) return c.redirect(`${originFor('app')}/invite/${encodeURIComponent(inviteToken.slice(0, 64))}`, 302);
        invitationId = inv.id;
        hint = inv.email;
      }
      const flowToken = randomToken(32);
      const state = randomToken(24);
      const nonce = randomToken(24);
      const verifier = randomToken(48);
      await query(
        `insert into platform.auth_flows (id_hash, realm, state, nonce, code_verifier, return_to, invitation_id) values ($1, $2, $3, $4, $5, $6, $7)`,
        [await sha256(flowToken), realm, state, nonce, verifier, safeReturnTo(c.req.query('return_to')), invitationId],
      );
      // Lax (not Strict): the cookie must come back on the redirect from the Cognito page.
      setCookie(c, names.flow, flowToken, { maxAge: 600, sameSite: 'Lax' });
      return c.redirect(await authorizeUrl(realm, { state, nonce, codeVerifier: verifier, loginHint: hint && hint.length < 255 ? hint : undefined }), 302);
    } catch (e) {
      if (e instanceof HttpError) return c.redirect(loginPage(realm, e.code), 302);
      return errorResponse(c, e);
    }
  });

  r.get('/callback', rateLimit(`${realm}-callback`, 30, 60_000), async (c) => {
    const flowToken = readCookie(c, names.flow);
    clearCookie(c, names.flow);
    const err = c.req.query('error');
    if (err) return c.redirect(loginPage(realm, err === 'access_denied' ? 'cancelled' : 'login_failed'), 302);
    try {
      if (!flowToken) throw new HttpError(400, 'login_expired', 'Sign-in took too long. Please try again.');
      // One use only: the flow row is deleted as it is read.
      const flow = await one(
        `delete from platform.auth_flows where id_hash = $1 and realm = $2 and created_at > now() - interval '10 minutes' returning *`,
        [await sha256(flowToken), realm],
      );
      const code = c.req.query('code');
      if (!flow || !code || c.req.query('state') !== flow.state) {
        throw new HttpError(400, 'login_expired', 'Sign-in took too long or was started in another window. Please try again.');
      }
      const login = await finishLogin(realm, { code, codeVerifier: flow.code_verifier, nonce: flow.nonce, startedAt: new Date(flow.created_at) });
      const meta = { ip: clientIp(c), userAgent: c.req.header('user-agent') || null };
      let returnTo = flow.return_to || '/';
      if (realm === 'app') {
        const userId = await resolveAppUser(login);
        await createSession(c, 'app', { userId }, meta);
        if (flow.invitation_id) {
          // Only the invited person can accept; anyone else just ends up signed in to their own account.
          const res = await transaction((t) => acceptInvitation(t, flow.invitation_id, userId));
          returnTo = res.ok ? `/?open=${res.orgId}` : `/?invite=${res.reason}`;
        }
      } else {
        const id = await resolveSuperAdmin(login);
        await createSession(c, 'admin', { superAdminId: id }, meta);
        await transaction((t) => audit(t, { type: 'super_admin', id, email: login.email }, 'super_admin.login', { ip: meta.ip }));
      }
      return c.redirect(`${originFor(realm)}${returnTo}`, 302);
    } catch (e) {
      if (e instanceof HttpError) return c.redirect(loginPage(realm, e.code), 302);
      console.error(`[auth:${realm}] callback failed`, e);
      return c.redirect(loginPage(realm, 'login_failed'), 302);
    }
  });

  r.post('/logout', csrf(realm), async (c) => {
    await revokeSession(c, realm);
    return c.json({ ok: true, logout_url: logoutUrl(realm) });
  });

  return r;
}

/** GET = status (does not extend the session); POST /ping = the person is active. */
export function sessionRoutes(realm: Realm) {
  const r = new Hono();
  r.get('/', async (c) => {
    const s = await checkSession(c, realm);
    if (!s.ok) return c.json({ active: false, reason: s.reason }, 401);
    return c.json({
      active: true,
      idle_minutes: config.idleMinutes,
      idle_expires_at: s.idleExpiresAt.toISOString(),
      expires_at: s.expiresAt.toISOString(),
    });
  });
  r.post('/ping', csrf(realm), async (c) => {
    const s = await checkSession(c, realm);
    if (!s.ok) {
      clearCookie(c, cookieNames[realm].session);
      return c.json({ active: false, reason: s.reason }, 401);
    }
    const idle = await recordActivity(s.session);
    return c.json({ active: true, idle_minutes: config.idleMinutes, idle_expires_at: idle?.toISOString(), expires_at: s.expiresAt.toISOString() });
  });
  return r;
}

/** Middleware: a valid session for this realm, or 401. */
export function requireSession(realm: Realm) {
  return async (c: Context, next: () => Promise<void>) => {
    const s = await checkSession(c, realm);
    if (!s.ok) {
      clearCookie(c, cookieNames[realm].session);
      return c.json({ error: s.reason === 'idle' || s.reason === 'expired' ? 'session_expired' : 'unauthenticated', reason: s.reason }, 401);
    }
    c.set('session' as never, s.session as never);
    c.header('X-MM-Idle-Expires', s.idleExpiresAt.toISOString());
    await next();
  };
}
