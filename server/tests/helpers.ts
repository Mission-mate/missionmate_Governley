/**
 * Test setup: a brand new database for each test file, migrated from scratch.
 * Needs a local Postgres. Set TEST_PG_ADMIN_URL, e.g. postgres://postgres@localhost:5433/postgres
 * (the default below uses a unix socket in /tmp on port 5433).
 */
import pg from 'pg';

const ADMIN_URL = Deno.env.get('TEST_PG_ADMIN_URL') || 'postgres://postgres@%2Ftmp:5433/postgres';

export async function freshDatabase(prefix = 'mm_test') {
  const name = `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`create database "${name}"`);
  await admin.end();
  const url = ADMIN_URL.replace(/\/[^/?]*(\?|$)/, `/${name}$1`);
  Deno.env.set('DATABASE_URL', url);
  return {
    name,
    url,
    async drop() {
      const { closePool } = await import('../src/db.ts');
      await closePool();
      const a = new pg.Client({ connectionString: ADMIN_URL });
      await a.connect();
      await a.query(`drop database if exists "${name}" with (force)`);
      await a.end();
    },
  };
}

export function setTestEnv(extra: Record<string, string> = {}) {
  const base: Record<string, string> = {
    APP_ORIGIN: 'http://app.test',
    ADMIN_ORIGIN: 'http://admin.test',
    COOKIE_SECURE: 'false',
    TRUST_PROXY: 'false',
    EMAIL_PROVIDER: 'log',
    SESSION_IDLE_MINUTES: '15',
    SESSION_MAX_HOURS: '12',
    ...extra,
  };
  for (const [k, v] of Object.entries(base)) Deno.env.set(k, v);
}

/**
 * The low-privilege "authenticator" login used for website requests (DATABASE_URL_WEB).
 * Call after migrations, because the anon/authenticated roles must exist first.
 */
export async function useWebLogin(dbUrl: string) {
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'mm_web_test') then
      create role mm_web_test login noinherit;
    end if; end $$`);
  await admin.query(`alter role mm_web_test login noinherit password 'mm_web_test_password'`);
  await admin.query('grant anon, authenticated to mm_web_test');
  await admin.end();
  const { closePool } = await import('../src/db.ts');
  await closePool();
  // Swap the user name and password whatever the admin URL looks like, so the tests can never
  // run website requests as the (super) admin user by mistake.
  const web = new URL(dbUrl);
  web.username = 'mm_web_test';
  web.password = 'mm_web_test_password';
  if (web.username !== 'mm_web_test') throw new Error('Could not build the web login URL');
  Deno.env.set('DATABASE_URL_WEB', web.toString());
}
