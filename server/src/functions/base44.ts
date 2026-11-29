/**
 * Server-side stand-in for supabase/functions/_shared/base44.ts, used when the 44 server
 * functions run inside this API instead of as Supabase Edge Functions.
 *
 * deno.json maps "../supabase/functions/_shared/base44.ts" to this file, so the function code
 * is used exactly as it is. What changes underneath:
 *   base44.entities.X.*               -> SQL as the signed-in person, in THEIR current organisation
 *                                        (row level security applies)
 *   base44.asServiceRole.entities.X.* -> SQL as service_role, still only in the current organisation
 *   base44.auth.me()                  -> the person's team-member record in the current organisation
 *   serve(handler)                    -> registers the handler (the API calls it), instead of Deno.serve
 *
 * The organisation always comes from the API (checked membership), never from the request body.
 */
// @ts-ignore shared JavaScript
import { Base44Error, normalizeRecord } from '../../../supabase/functions/_shared/b44/entities.js';
import { asService, asUser, DbUser } from '../db.ts';
import { entitiesFor } from '../data/entities.ts';
// @ts-ignore shared TypeScript
import { invokeLLM } from '../../../supabase/functions/_shared/llm.ts';
// @ts-ignore shared TypeScript
import { sendEmail } from '../../../supabase/functions/_shared/email.ts';

export interface FnOrg {
  id: string;
  slug: string;
  name: string;
  schema_name: string;
}

export type FnContext =
  | { kind: 'user'; user: DbUser; org: FnOrg }
  | { kind: 'cron'; org: FnOrg }
  | { kind: 'anonymous'; org: FnOrg };

const contexts = new WeakMap<Request, FnContext>();

export function bindContext(req: Request, ctx: FnContext) {
  contexts.set(req, ctx);
}

export function contextOf(req: Request): FnContext {
  const ctx = contexts.get(req);
  if (!ctx) throw new Base44Error('Authentication required', 401, 'UNAUTHENTICATED', { error: 'Unauthorized' });
  return ctx;
}

/** The identity used by scheduled jobs and record triggers (Base44 ran these as the app). */
export const SYSTEM_USER = Object.freeze({
  id: 'system',
  email: 'system@automation.local',
  full_name: 'System Automation',
  role: 'admin',
  status: 'active',
  is_system: true,
});

const unauthorized = () => new Base44Error('Authentication required', 401, 'UNAUTHENTICATED', { error: 'Unauthorized' });

/** entities.<Name>.<method>(...) where every call runs in its own transaction. */
function lazyEntities(run: <T>(fn: (ents: any) => Promise<T>) => Promise<T>) {
  return new Proxy({} as Record<string, any>, {
    get(_t, name) {
      if (typeof name !== 'string' || name === 'then') return undefined;
      return new Proxy({} as Record<string, any>, {
        get(_h, method) {
          if (typeof method !== 'string' || method === 'then') return undefined;
          if (method === 'subscribe') return () => () => {};
          return (...args: unknown[]) => run((ents) => ents[name][method](...args));
        },
      });
    },
  });
}

function makeCore() {
  const notYet = (what: string) => {
    throw new Base44Error(`${what} is not available yet on this server`, 501, 'NOT_AVAILABLE', { error: what });
  };
  return {
    InvokeLLM: (params: Record<string, unknown>) => invokeLLM(params),
    SendEmail: (params: { to: string; subject: string; body: string; from_name?: string }) => sendEmail(params),
    // Files move to S3 in the next step (see docs/AWS_SETUP.md).
    CreateFileSignedUrl: (_p: unknown) => notYet('File links'),
    UploadFile: (_p: unknown) => notYet('File upload'),
  };
}

const connectors = {
  async getConnection(_type: string) {
    throw new Base44Error('No calendar is connected', 404, 'NOT_CONNECTED', {});
  },
};

/** Registry: serve(handler) during module load records it under the slug being loaded. */
export const registry = new Map<string, { handler: (req: Request) => Response | Promise<Response>; public: boolean }>();
let loadingSlug: string | null = null;
export function setLoadingSlug(slug: string | null) {
  loadingSlug = slug;
}

export function serve(handler: (req: Request) => Response | Promise<Response>, options: { public?: boolean } = {}) {
  if (!loadingSlug) throw new Error('serve() called outside the function loader');
  registry.set(loadingSlug, { handler, public: !!options.public });
}

/** Stand-in for Base44 identify(); kept for compatibility. */
export function identify(req: Request) {
  const ctx = contexts.get(req);
  return Promise.resolve(ctx ? (ctx.kind === 'user' ? { kind: 'user', user: ctx.user } : { kind: ctx.kind }) : { kind: 'anonymous' });
}

export function getServiceClient(): never {
  throw new Error('getServiceClient is not available on this server; use base44.asServiceRole.entities');
}

// deno-lint-ignore no-explicit-any
export function createClientFromRequest(req: Request): any {
  const ctx = contexts.get(req);
  const schema = ctx?.org.schema_name;

  const asServiceEntities = lazyEntities((fn) => {
    if (!ctx || !schema) throw unauthorized();
    const actor = ctx.kind === 'user' ? { type: 'user' as const, id: ctx.user.id, email: ctx.user.email } : { type: 'system' as const };
    return asService(schema, (c) => fn(entitiesFor(c, schema)), actor);
  });

  const userEntities = lazyEntities((fn) => {
    if (!ctx || !schema) throw unauthorized();
    if (ctx.kind === 'cron') return asService(schema, (c) => fn(entitiesFor(c, schema)), { type: 'system' });
    if (ctx.kind !== 'user') throw unauthorized();
    return asUser(ctx.user, schema, (c) => fn(entitiesFor(c, schema)));
  });

  const auth = {
    async me() {
      if (!ctx) throw unauthorized();
      if (ctx.kind === 'cron') return { ...SYSTEM_USER };
      if (ctx.kind !== 'user') throw unauthorized();
      const row = await asService(ctx.org.schema_name, async (c) =>
        (await c.query(`select * from "${ctx.org.schema_name}".users where id = $1`, [ctx.user.id])).rows[0]
      );
      if (!row) throw new Base44Error('User not registered for this app', 403, 'user_not_registered', {});
      if (row.status === 'suspended' || row.status === 'pending') {
        throw new Base44Error('This account does not have access', 403, 'user_not_registered', {});
      }
      return { ...normalizeRecord(row), email: row.email || ctx.user.email };
    },
    async isAuthenticated() {
      return ctx?.kind === 'user' || ctx?.kind === 'cron';
    },
  };

  return {
    auth,
    entities: userEntities,
    integrations: { Core: makeCore() },
    asServiceRole: {
      entities: asServiceEntities,
      integrations: { Core: makeCore() },
      connectors,
    },
    functions: {
      /** Call another server function as the same caller, in the same organisation. */
      async invoke(name: string, payload: unknown = {}) {
        if (!ctx) throw unauthorized();
        const { runFunction } = await import('./loader.ts');
        const res = await runFunction(name, ctx, payload);
        const text = await res.text();
        let data: unknown = text;
        try {
          data = text ? JSON.parse(text) : null;
        } catch { /* text */ }
        if (!res.ok) throw Object.assign(new Error(`Request failed with status code ${res.status}`), { status: res.status, response: { status: res.status, data } });
        return { data, status: res.status };
      },
    },
  };
}
