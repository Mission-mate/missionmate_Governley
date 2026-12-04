/**
 * One-time database setup with the RDS master user (see docs/AWS_SETUP.md, step "Database").
 * Run once per environment. Safe to run again (it resets the two passwords to the given values).
 *
 *   DB_ENV=prod  (or dev; leave empty for local development)
 *   MASTER_DATABASE_URL=postgres://master:…@host:5432/postgres
 *     or MASTER_DB_HOST + MASTER_DB_USER + MASTER_DB_PASSWORD (as in the RDS-managed secret)
 *   APP_DB_PASSWORD=…  WEB_DB_PASSWORD=…
 *   DB_CA_FILE=/app/server/certs/rds-global-bundle.pem   (on AWS: check the server's certificate)
 *   deno task bootstrap-db
 *
 * Creates (with DB_ENV=prod; dev is the same with "dev"):
 *   database missionmate_prod
 *   mm_prod_app   owner of that database; used by the API for platform tables, schema changes
 *                 and server functions (DATABASE_URL)
 *   mm_prod_web   the low-privilege "authenticator" for website requests (DATABASE_URL_WEB):
 *                 no rights of its own, may only switch to anon / authenticated
 *   anon, authenticated, service_role   request roles (no login; shared by every database)
 *
 * Dev and prod may share one database server. Nobody may connect to a database except its own
 * two logins (CONNECT is taken away from everyone else), so the dev logins cannot reach prod data.
 * Without DB_ENV the names are missionmate / missionmate_app / missionmate_web (local development).
 */
import pg from 'pg';
import { dbSsl } from '../src/db.ts';

const env = (Deno.env.get('DB_ENV') || '').trim();
if (env && !/^[a-z]{2,10}$/.test(env)) {
  console.error('DB_ENV must be a short lower-case word, e.g. prod or dev');
  Deno.exit(1);
}
const database = env ? `missionmate_${env}` : 'missionmate';
const appRole = env ? `mm_${env}_app` : 'missionmate_app';
const webRole = env ? `mm_${env}_web` : 'missionmate_web';

function masterUrl(): string | null {
  const url = Deno.env.get('MASTER_DATABASE_URL');
  if (url) return url;
  const host = Deno.env.get('MASTER_DB_HOST');
  const user = Deno.env.get('MASTER_DB_USER');
  const pw = Deno.env.get('MASTER_DB_PASSWORD');
  if (!host || !user || !pw) return null;
  const port = Deno.env.get('MASTER_DB_PORT') || '5432';
  return `postgres://${encodeURIComponent(user)}:${encodeURIComponent(pw)}@${host}:${port}/postgres`;
}

const url = masterUrl();
const appPw = Deno.env.get('APP_DB_PASSWORD');
const webPw = Deno.env.get('WEB_DB_PASSWORD');
if (!url || !appPw || !webPw) {
  console.error('Set MASTER_DATABASE_URL (or MASTER_DB_HOST/USER/PASSWORD), APP_DB_PASSWORD and WEB_DB_PASSWORD');
  Deno.exit(1);
}
if (appPw.length < 20 || webPw.length < 20) {
  console.error('Use passwords of at least 20 characters');
  Deno.exit(1);
}

const c = new pg.Client({ connectionString: url, ssl: dbSsl() });
await c.connect();
const lit = (s: string) => `'${s.replace(/'/g, "''")}'`;
const exists = async (role: string) => (await c.query('select 1 from pg_roles where rolname = $1', [role])).rows.length > 0;

for (const role of ['anon', 'authenticated', 'service_role']) {
  if (!(await exists(role))) await c.query(`create role ${role} nologin noinherit`);
}
if (!(await exists(appRole))) await c.query(`create role ${appRole} login password ${lit(appPw)}`);
else await c.query(`alter role ${appRole} login password ${lit(appPw)}`);
if (!(await exists(webRole))) await c.query(`create role ${webRole} login noinherit password ${lit(webPw)}`);
else await c.query(`alter role ${webRole} login noinherit password ${lit(webPw)}`);

await c.query(`grant anon, authenticated, service_role to ${appRole}`);
await c.query(`grant anon, authenticated to ${webRole}`);
// RDS: the master user must be a member of the owner role to create a database owned by it.
await c.query(`grant ${appRole} to current_user`).catch(() => {});

const db = await c.query('select 1 from pg_database where datname = $1', [database]);
if (!db.rows.length) await c.query(`create database ${database} owner ${appRole}`);
// Only this environment's two logins may connect (the owner keeps CONNECT through ownership).
await c.query(`revoke all on database ${database} from public`);
await c.query(`grant connect on database ${database} to ${webRole}`);
// The template databases must not hand CONNECT to everyone either.
await c.query('revoke connect on database postgres from public').catch(() => {});
await c.end();
console.log(`Done: database ${database}, logins ${appRole} and ${webRole}. Now run the migrations.`);
