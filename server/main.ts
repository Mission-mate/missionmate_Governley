/**
 * Missionmate API server.
 *   deno task start      (production: run `deno task migrate` first, as a one-off task)
 */
import { buildApp } from './src/app.ts';
import { config } from './src/config.ts';
import { cleanup } from './src/auth/sessions.ts';

const app = buildApp();

// Remove expired sessions and unfinished sign-ins every 10 minutes.
setInterval(() => cleanup().catch((e) => console.error('[cleanup]', e.message)), 10 * 60_000);

Deno.serve({ port: config.port, hostname: '0.0.0.0' }, (req, info) => app.fetch(req, { remoteAddr: info.remoteAddr }));
console.log(`[api] listening on :${config.port}`);
