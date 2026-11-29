/**
 * One-time database setup with the RDS master user (see docs/AWS_SETUP.md, step "Database").
 *
 *   MASTER_DATABASE_URL=postgres://master:…@host:5432/postgres \
 *   APP_DB_PASSWORD=… WEB_DB_PASSWORD=… deno task bootstrap-db
 *
 * Creates:
 *   missionmate_app   owner of the "missionmate" database; used by the API for platform tables,
 *                     schema changes and server functions (DATABASE_URL)
 *   missionmate_web   the low-privilege "authenticator" for website requests (DATABASE_URL_WEB):
 *                     no rights of its own, may only switch to anon / authenticated
 *   anon, authenticated, service_role   request roles (no login)
 *   database missionmate
 */
import pg from 'pg';

const url = Deno.env.get('MASTER_DATABASE_URL');
const appPw = Deno.env.get('APP_DB_PASSWORD');
const webPw = Deno.env.get('WEB_DB_PASSWORD');
if (!url || !appPw || !webPw) {
  console.error('Set MASTER_DATABASE_URL, APP_DB_PASSWORD and WEB_DB_PASSWORD');
  Deno.exit(1);
}
if (appPw.length < 20 || webPw.length < 20) {
  console.error('Use passwords of at least 20 characters');
  Deno.exit(1);
}

const c = new pg.Client({ connectionString: url });
await c.connect();
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const exists = async (role: string) => (await c.query('select 1 from pg_roles where rolname = $1', [role])).rows.length > 0;

for (const role of ['anon', 'authenticated', 'service_role']) {
  if (!(await exists(role))) await c.query(`create role ${role} nologin noinherit`);
}
if (!(await exists('missionmate_app'))) await c.query(`create role missionmate_app login password ${lit(appPw)}`);
else await c.query(`alter role missionmate_app login password ${lit(appPw)}`);
if (!(await exists('missionmate_web'))) await c.query(`create role missionmate_web login noinherit password ${lit(webPw)}`);
else await c.query(`alter role missionmate_web login noinherit password ${lit(webPw)}`);

await c.query('grant anon, authenticated, service_role to missionmate_app');
await c.query('grant anon, authenticated to missionmate_web');
// RDS: the master user must be a member of the owner role to create a database owned by it.
await c.query('grant missionmate_app to current_user').catch(() => {});

const db = await c.query(`select 1 from pg_database where datname = 'missionmate'`);
if (!db.rows.length) await c.query('create database missionmate owner missionmate_app');
await c.query('revoke all on database missionmate from public');
await c.query('grant connect on database missionmate to missionmate_web');
await c.end();
console.log('Done. Now run: deno task migrate   (with DATABASE_URL for missionmate_app)');
