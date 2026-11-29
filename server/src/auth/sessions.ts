/**
 * Server-side sessions.
 *
 *  - The cookie holds a random 256-bit token. The database only stores its SHA-256, so a copy
 *    of the database (or a backup) cannot be used to sign in.
 *  - Cookie: HttpOnly (JavaScript can't read it), Secure (https only), SameSite=Strict (other
 *    websites can't send it), "__Host-" prefix (only this exact host). No expiry date: it is
 *    deleted when the browser is closed.
 *  - Ends after SESSION_IDLE_MINUTES (15) without user activity, and after SESSION_MAX_HOURS
 *    (12) in any case. Both are checked here on every request, so the browser cannot extend them.
 *  - "Activity" is only recorded by /api/session/ping, which the website sends (at most once a
 *    minute) while the person is clicking, typing or scrolling. Background refreshes of data
 *    do NOT keep a session alive.
 */
import type { Context } from 'hono';
import { config, cookieNames, Realm } from '../config.ts';
import { query } from '../db.ts';
import { randomToken, sha256 } from './oidc.ts';

export interface SessionRow {
  id_hash: string;
  realm: Realm;
  user_id: string | null;
  super_admin_id: string | null;
  created_at: string;
  last_activity_at: string;
  last_request_at: string;
  expires_at: string;
}

export type SessionCheck =
  | { ok: true; session: SessionRow; idleExpiresAt: Date; expiresAt: Date }
  | { ok: false; reason: 'none' | 'expired' | 'idle' | 'revoked' };

const maxHours = (realm: Realm) => (realm === 'admin' ? config.adminMaxSessionHours : config.maxSessionHours);
const idleMs = () => config.idleMinutes * 60_000;

export function readCookie(c: Context, name: string): string | null {
  const header = c.req.header('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) {
      const v = part.slice(i + 1).trim();
      return /^[A-Za-z0-9_-]{20,200}$/.test(v) ? v : null;
    }
  }
  return null;
}

export function setCookie(c: Context, name: string, value: string, opts: { maxAge?: number; sameSite?: 'Strict' | 'Lax' } = {}) {
  const parts = [`${name}=${value}`, 'Path=/', 'HttpOnly', `SameSite=${opts.sameSite || 'Strict'}`];
  if (config.cookieSecure) parts.push('Secure');
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
  c.header('Set-Cookie', parts.join('; '), { append: true });
}

export function clearCookie(c: Context, name: string) {
  setCookie(c, name, 'deleted', { maxAge: 0 });
}

export async function createSession(
  c: Context,
  realm: Realm,
  subject: { userId?: string; superAdminId?: string },
  meta: { ip: string | null; userAgent: string | null },
) {
  const token = randomToken(32);
  const idHash = await sha256(token);
  const expires = new Date(Date.now() + maxHours(realm) * 3_600_000);
  await query(
    `insert into platform.sessions (id_hash, realm, user_id, super_admin_id, expires_at, ip, user_agent)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [idHash, realm, subject.userId || null, subject.superAdminId || null, expires.toISOString(), meta.ip, (meta.userAgent || '').slice(0, 300)],
  );
  setCookie(c, cookieNames[realm].session, token);
  return { idHash, expiresAt: expires };
}

export async function checkSession(c: Context, realm: Realm): Promise<SessionCheck> {
  const token = readCookie(c, cookieNames[realm].session);
  if (!token) return { ok: false, reason: 'none' };
  const idHash = await sha256(token);
  const rows = await query<SessionRow & { revoked_at: string | null }>(
    `select * from platform.sessions where id_hash = $1 and realm = $2`,
    [idHash, realm],
  );
  const s = rows[0];
  if (!s) return { ok: false, reason: 'none' };
  if (s.revoked_at) return { ok: false, reason: 'revoked' };
  const now = Date.now();
  const expiresAt = new Date(s.expires_at);
  const idleExpiresAt = new Date(new Date(s.last_activity_at).getTime() + idleMs());
  if (now >= expiresAt.getTime() || now >= idleExpiresAt.getTime()) {
    await query(`update platform.sessions set revoked_at = now() where id_hash = $1 and revoked_at is null`, [idHash]);
    return { ok: false, reason: now >= expiresAt.getTime() ? 'expired' : 'idle' };
  }
  // Remember when the session was last used (for "online now"), at most every 30 seconds.
  if (now - new Date(s.last_request_at).getTime() > 30_000) {
    query(`update platform.sessions set last_request_at = now() where id_hash = $1`, [idHash]).catch(() => {});
    if (s.user_id) query(`update platform.users set last_seen_at = now() where id = $1`, [s.user_id]).catch(() => {});
  }
  return { ok: true, session: s, idleExpiresAt, expiresAt };
}

/** The person is active (clicking, typing…): push the idle timeout forward. */
export async function recordActivity(s: SessionRow) {
  const rows = await query<{ last_activity_at: string }>(
    `update platform.sessions set last_activity_at = now(), last_request_at = now()
      where id_hash = $1 and revoked_at is null returning last_activity_at`,
    [s.id_hash],
  );
  return rows[0] ? new Date(new Date(rows[0].last_activity_at).getTime() + idleMs()) : null;
}

export async function revokeSession(c: Context, realm: Realm) {
  const token = readCookie(c, cookieNames[realm].session);
  if (token) await query(`update platform.sessions set revoked_at = now() where id_hash = $1 and revoked_at is null`, [await sha256(token)]);
  clearCookie(c, cookieNames[realm].session);
}

export async function revokeAllForUser(userId: string) {
  await query(`update platform.sessions set revoked_at = now() where user_id = $1 and revoked_at is null`, [userId]);
}

export async function revokeAllForSuperAdmin(id: string) {
  await query(`update platform.sessions set revoked_at = now() where super_admin_id = $1 and revoked_at is null`, [id]);
}

/** Removes old rows (run every few minutes). */
export async function cleanup() {
  await query(`delete from platform.sessions where expires_at < now() - interval '7 days' or revoked_at < now() - interval '7 days'`);
  await query(`delete from platform.auth_flows where created_at < now() - interval '15 minutes'`);
}
