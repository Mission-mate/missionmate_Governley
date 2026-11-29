/**
 * POST /api/functions/:name                  server functions for signed-in people (current organisation)
 * POST /api/public/:orgSlug/functions/:name  the few functions marked public (the /join membership form)
 */
import { Hono } from 'hono';
import { DbUser, one } from '../db.ts';
import { errorResponse, HttpError } from '../http.ts';
import { csrf, rateLimit } from '../security.ts';
import { requireSession } from './auth.ts';
import { OrgContext, requireOrg } from './app.ts';
import { runFunction } from '../functions/loader.ts';

const MAX_BODY = 25_000_000;

function tooLarge(req: Request) {
  return Number(req.headers.get('content-length') || '0') > MAX_BODY;
}

export function functionRoutes() {
  const r = new Hono();
  r.use('*', csrf('app'), requireSession('app'), requireOrg);
  r.post('/:name', async (c) => {
    try {
      if (tooLarge(c.req.raw)) throw new HttpError(413, 'too_large', 'Request is too large');
      const user = c.get('user' as never) as DbUser;
      const org = c.get('org' as never) as OrgContext;
      const res = await runFunction(c.req.param('name'), { kind: 'user', user: { id: user.id, email: user.email }, org }, c.req.raw);
      return safeResponse(res);
    } catch (e) {
      return errorResponse(c, e);
    }
  });
  return r;
}

export function publicFunctionRoutes() {
  const r = new Hono();
  r.use('*', csrf('app'), rateLimit('public-fn', 30, 60_000));
  r.post('/:orgSlug/functions/:name', async (c) => {
    try {
      if (tooLarge(c.req.raw)) throw new HttpError(413, 'too_large', 'Request is too large');
      const slug = c.req.param('orgSlug');
      if (!/^[a-z0-9-]{1,40}$/.test(slug)) throw new HttpError(404, 'not_found', 'Not found');
      const org = await one(`select id, slug, name, schema_name from platform.organizations where slug = $1 and status = 'active'`, [slug]);
      if (!org) throw new HttpError(404, 'not_found', 'Not found');
      const res = await runFunction(c.req.param('name'), { kind: 'anonymous', org }, c.req.raw, { requirePublic: true });
      return safeResponse(res);
    } catch (e) {
      return errorResponse(c, e);
    }
  });
  return r;
}

/** Functions return their own Response; never let them set cookies or CORS headers. */
function safeResponse(res: Response) {
  const headers = new Headers();
  const type = res.headers.get('content-type');
  if (type) headers.set('content-type', type);
  const disp = res.headers.get('content-disposition');
  if (disp) headers.set('content-disposition', disp);
  return new Response(res.body, { status: res.status, headers });
}
