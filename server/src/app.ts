import { Hono } from 'hono';
import type { Context, Next } from 'hono';
import { originFor, Realm } from './config.ts';
import { securityHeaders } from './security.ts';
import { authRoutes, sessionRoutes } from './routes/auth.ts';
import { appRoutes } from './routes/app.ts';
import { platformRoutes } from './routes/platform.ts';
import { functionRoutes, publicFunctionRoutes } from './routes/functions.ts';
import { inviteRoutes } from './routes/invites.ts';
import { one } from './db.ts';

/** Admin routes answer only on the admin panel's address, website routes only on the website's. */
function hostGuard(realm: Realm) {
  const expected = (() => {
    try {
      return new URL(originFor(realm)).host;
    } catch {
      return '';
    }
  })();
  return async (c: Context, next: Next) => {
    if (expected) {
      // Deno builds the request URL from the Host header. CloudFront forwards the viewer's Host
      // (origin request policy "AllViewer…") and only for its own alternate domain names, so it can be
      // trusted. X-Forwarded-Host is ignored on purpose: a browser or script could send any value.
      const host = new URL(c.req.url).host;
      if (host !== expected) return c.json({ error: 'not_found' }, 404);
    }
    await next();
  };
}

export function buildApp() {
  const app = new Hono();
  app.use('*', securityHeaders);

  app.get('/api/health', async (c) => {
    const db = await one('select 1 as ok').then(() => true, () => false);
    return c.json({ ok: db }, db ? 200 : 503);
  });

  app.use('/api/admin-auth/*', hostGuard('admin'));
  app.use('/api/admin-session/*', hostGuard('admin'));
  app.use('/api/platform/*', hostGuard('admin'));
  app.route('/api/admin-auth', authRoutes('admin'));
  app.route('/api/admin-session', sessionRoutes('admin'));
  app.route('/api/platform', platformRoutes());

  app.use('/api/auth/*', hostGuard('app'));
  app.use('/api/session/*', hostGuard('app'));
  app.use('/api/public/*', hostGuard('app'));
  app.route('/api/auth', authRoutes('app'));
  app.route('/api/session', sessionRoutes('app'));
  app.route('/api/public/invites', inviteRoutes());
  app.route('/api/public', publicFunctionRoutes());

  app.use('/api/*', async (c, next) => {
    const p = new URL(c.req.url).pathname;
    if (p.startsWith('/api/platform') || p.startsWith('/api/admin-')) return c.json({ error: 'not_found' }, 404);
    return hostGuard('app')(c, next);
  });
  app.route('/api/functions', functionRoutes());
  app.route('/api', appRoutes());

  app.notFound((c) => c.json({ error: 'not_found' }, 404));
  app.onError((err, c) => {
    console.error('[api] unhandled', err);
    return c.json({ error: 'server_error', message: 'Something went wrong. Please try again.' }, 500);
  });
  return app;
}
