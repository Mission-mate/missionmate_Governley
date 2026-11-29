import type { Context } from 'hono';
import { config } from './config.ts';

/** An error that is safe to show: status + short code + message. Anything else becomes a plain 500. */
export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

/** Postgres error codes that come from the row level security rules / constraints. */
const PG_STATUS: Record<string, number> = {
  '42501': 403, // permission denied / blocked by a rule
  '23505': 409, // duplicate
  '23514': 400, // check failed (e.g. last owner)
  '23502': 400,
  '22P02': 400,
  '22007': 400,
  '22008': 400,
  '42703': 400,
};

export function errorResponse(c: Context, err: unknown) {
  if (err instanceof HttpError) {
    return c.json({ error: err.code, message: err.message, ...err.extra }, err.status as any);
  }
  const e = err as { code?: string; message?: string; status?: number; data?: unknown; name?: string };
  // Errors raised by the shared entities adapter (Base44Error) already carry a status and safe data.
  if (e?.name === 'Base44Error' && typeof e.status === 'number' && e.status < 500) {
    return c.json({ error: (e as any).code || 'error', message: e.message, data: e.data }, e.status as any);
  }
  if (e?.code && PG_STATUS[e.code]) {
    return c.json({ error: e.code, message: e.message, code: e.code }, PG_STATUS[e.code] as any);
  }
  console.error('[api] unexpected error', err);
  return c.json({ error: 'server_error', message: 'Something went wrong. Please try again.' }, 500);
}

/** The caller's IP: the last address added by our own load balancer, never one the browser made up. */
export function clientIp(c: Context): string | null {
  if (config.trustProxy) {
    // Set by CloudFront (origin request policy "CloudFront-Viewer-Address"): "1.2.3.4:5678".
    const viewer = c.req.header('cloudfront-viewer-address');
    if (viewer) return viewer.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    const xff = c.req.header('x-forwarded-for');
    if (xff) {
      // Each proxy appends the address it saw. Count back from the right by the number of our own
      // proxies (CloudFront + load balancer = 2); entries further left can be made up by the browser.
      const parts = xff.split(',').map((s) => s.trim()).filter(Boolean);
      const hops = Math.max(1, Number(Deno.env.get('TRUSTED_PROXY_HOPS') || 2));
      return parts[Math.max(0, parts.length - hops)] || null;
    }
  }
  const info = (c.env as any)?.remoteAddr;
  return info?.hostname ?? null;
}

export async function readJson<T = any>(c: Context, maxBytes = 1_000_000): Promise<T> {
  const len = Number(c.req.header('content-length') || '0');
  if (len > maxBytes) throw new HttpError(413, 'too_large', 'Request is too large');
  const text = await c.req.text();
  if (text.length > maxBytes) throw new HttpError(413, 'too_large', 'Request is too large');
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(400, 'bad_json', 'Request body is not valid JSON');
  }
}
