/**
 * Request-level protections shared by every route.
 *
 *  - CSRF: every request that changes something must come from our own website: the Origin
 *    header must be the app's (or admin panel's) address AND the custom X-MM-CSRF header must be
 *    present. Other websites cannot add custom headers without a CORS preflight, and this API
 *    never answers preflights, so they are always stopped. The session cookie is also
 *    SameSite=Strict, so it is not even sent with requests from other sites.
 *  - Security headers on every API response (no caching, no framing, no MIME sniffing).
 *  - A simple per-IP rate limit for the sign-in endpoints.
 */
import type { Context, Next } from 'hono';
import { config, originFor, Realm } from './config.ts';
import { clientIp } from './http.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD']);

export function csrf(realm: Realm) {
  return async (c: Context, next: Next) => {
    if (c.req.method === 'OPTIONS') return c.body(null, 405);
    if (!SAFE_METHODS.has(c.req.method)) {
      const origin = c.req.header('origin');
      if (!origin || origin !== originFor(realm)) {
        return c.json({ error: 'bad_origin', message: 'Request blocked (wrong origin).' }, 403);
      }
      if (c.req.header('x-mm-csrf') !== '1') {
        return c.json({ error: 'csrf', message: 'Request blocked (missing security header).' }, 403);
      }
    }
    await next();
  };
}

export async function securityHeaders(c: Context, next: Next) {
  await next();
  c.header('Cache-Control', 'no-store');
  c.header('Pragma', 'no-cache');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'same-origin');
  c.header('Cross-Origin-Resource-Policy', 'same-origin');
  if (config.cookieSecure) c.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
  if (!c.res.headers.get('Content-Security-Policy')) {
    c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  }
}

/** Fixed-window counter per IP and key, in memory (each server task counts on its own). */
const buckets = new Map<string, { n: number; reset: number }>();
export function rateLimit(key: string, limit: number, windowMs: number) {
  return async (c: Context, next: Next) => {
    const id = `${key}:${clientIp(c) || 'unknown'}`;
    const now = Date.now();
    let b = buckets.get(id);
    if (!b || b.reset < now) {
      b = { n: 0, reset: now + windowMs };
      buckets.set(id, b);
    }
    b.n++;
    if (b.n > limit) {
      c.header('Retry-After', String(Math.ceil((b.reset - now) / 1000)));
      return c.json({ error: 'rate_limited', message: 'Too many attempts. Please wait a minute and try again.' }, 429);
    }
    if (buckets.size > 50_000) {
      for (const [k, v] of buckets) if (v.reset < now) buckets.delete(k);
    }
    await next();
  };
}

/** Only allow same-site relative paths as "where to go after sign-in". */
export function safeReturnTo(v: unknown): string {
  const s = String(v ?? '');
  if (!s.startsWith('/') || s.startsWith('//') || s.startsWith('/\\') || s.includes('\n') || s.length > 500) return '/';
  if (s.startsWith('/api/')) return '/';
  return s;
}
