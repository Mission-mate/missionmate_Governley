/**
 * Database access.
 *
 * Two ways to talk to an organisation's data, both inside one transaction:
 *
 *   asUser(user, schema, fn)    for requests from the website. The transaction switches to the
 *                               "authenticated" role and carries the person's id and email, so the
 *                               row level security rules in that organisation's schema decide
 *                               every row they can see or change.
 *   asService(schema, fn)       for trusted server code (server functions, provisioning). Runs as
 *                               "service_role", which has an allow-all rule.
 *
 * Platform tables (organisations, sessions, …) are read with the API's own login through query().
 *
 * Two database logins (defence in depth):
 *   DATABASE_URL      the owner: platform tables, schema changes, service_role work
 *   DATABASE_URL_WEB  the "authenticator": NOINHERIT and only a member of anon/authenticated.
 *                     Website requests use it, so even a mistake in a query could never reach
 *                     the platform tables or service_role — that login simply has no rights.
 * Nothing here ever puts a value into SQL text: identifiers are checked against a strict pattern
 * and quoted, values always go in as $1, $2, … parameters.
 */
import pg from 'pg';
import { config } from './config.ts';

export interface QueryResult {
  rows: any[];
  rowCount: number | null;
}
/** The part of a pg client we use (kept small so tests and the SQL builder can rely on it). */
export interface Client {
  query(sql: string, params?: unknown[]): Promise<QueryResult>;
}

// Return values in the same shapes PostgREST / Supabase did, so the app code is unaffected:
//   numbers as numbers, dates as 'YYYY-MM-DD', timestamps as ISO strings ('…T…+00:00').
const isoTs = (v: string) => {
  let s = v.replace(' ', 'T');
  if (/[+-]\d\d$/.test(s)) s += ':00';
  return s;
};
pg.types.setTypeParser(20, (v: string) => Number(v)); // bigint
pg.types.setTypeParser(1700, (v: string) => Number(v)); // numeric
pg.types.setTypeParser(1082, (v: string) => v); // date
pg.types.setTypeParser(1114, (v: string) => isoTs(v)); // timestamp
pg.types.setTypeParser(1184, (v: string) => isoTs(v)); // timestamptz

let pool: any = null;
let webPool: any = null;
let warned = false;

/**
 * TLS to the database. On AWS, DB_CA_FILE points at the Amazon RDS certificate bundle baked into the
 * image, and the server's certificate AND host name are checked (no "trust anything" mode).
 * Locally (no DB_CA_FILE) the connection string decides.
 */
export function dbSsl(): { ca: string; rejectUnauthorized: true } | undefined {
  const file = Deno.env.get('DB_CA_FILE');
  return file ? { ca: Deno.readTextFileSync(file), rejectUnauthorized: true } : undefined;
}

function makePool(url: string, name: string, max: number) {
  const p = new pg.Pool({
    connectionString: url,
    ssl: dbSsl(),
    max,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: name,
  });
  p.on('error', (e: Error) => console.error(`[db] idle client error (${name})`, e.message));
  return p;
}

export function getPool(): any {
  if (!pool) {
    const url = Deno.env.get('DATABASE_URL') || config.databaseUrl;
    if (!url) throw new Error('DATABASE_URL is not set');
    pool = makePool(url, 'missionmate-api', Math.max(2, Math.ceil(config.dbPoolSize / 2)));
  }
  return pool;
}

export function getWebPool(): any {
  if (!webPool) {
    const url = Deno.env.get('DATABASE_URL_WEB');
    if (!url) {
      if (!warned) console.warn('[db] DATABASE_URL_WEB is not set: website requests use the owner login (development only).');
      warned = true;
      return getPool();
    }
    webPool = makePool(url, 'missionmate-web', config.dbPoolSize);
  }
  return webPool;
}

export async function closePool() {
  if (webPool) await webPool.end();
  if (pool) await pool.end();
  pool = null;
  webPool = null;
}

export async function query<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await getPool().query(sql, params);
  return res.rows as T[];
}

export async function one<T = any>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await query<T>(sql, params);
  return rows[0] ?? null;
}

const SCHEMA_RE = /^org_[a-z0-9_]{1,50}$/;

export function assertSchema(schema: string) {
  if (!SCHEMA_RE.test(schema)) throw new Error('Invalid organisation schema name');
  return schema;
}

/** "a" -> "\"a\"" (only for names that are already checked against a whitelist / pattern) */
export const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

export async function transaction<T>(fn: (c: Client) => Promise<T>, from: any = getPool()): Promise<T> {
  const c = await from.connect();
  try {
    await c.query('begin');
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export interface DbUser {
  id: string;
  email: string;
}

/** Runs fn as the signed-in person: row level security applies to everything it does. */
export function asUser<T>(user: DbUser, schema: string, fn: (c: Client) => Promise<T>): Promise<T> {
  assertSchema(schema);
  return transaction(async (c) => {
    await c.query(`select set_config('request.jwt.claims', $1, true), set_config('statement_timeout', '30s', true)`, [
      JSON.stringify({ sub: user.id, email: user.email, role: 'authenticated' }),
    ]);
    await c.query('set local role authenticated');
    return fn(c);
  }, getWebPool());
}

export interface Actor {
  type: 'super_admin' | 'user' | 'system';
  id?: string | null;
  email?: string | null;
}

/** Runs fn as trusted server code. `actor` is only used for created_by / the audit log. */
export function asService<T>(schema: string | null, fn: (c: Client) => Promise<T>, actor?: Actor): Promise<T> {
  if (schema) assertSchema(schema);
  return transaction(async (c) => {
    await c.query(
      `select set_config('request.jwt.claims', $1, true),
              set_config('app.actor_type', $2, true),
              set_config('app.actor_id', $3, true),
              set_config('app.actor_email', $4, true),
              set_config('statement_timeout', '60s', true)`,
      [
        actor?.type === 'user' && actor.id ? JSON.stringify({ sub: actor.id, email: actor.email, role: 'service_role' }) : '',
        actor?.type || 'system',
        actor?.id || '',
        actor?.email || '',
      ],
    );
    await c.query('set local role service_role');
    return fn(c);
  });
}
