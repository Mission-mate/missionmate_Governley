/**
 * Schema changes.
 *
 *   server/db/cluster/*.sql   roles + auth helpers (safe to re-run every time)
 *   server/db/platform/*.sql  the shared platform schema (each file runs once)
 *   server/db/tenant/*.sql    one organisation's schema (each file runs once PER organisation)
 *
 * migrateAll() is run by `deno task migrate` before each deployment (one task at a time,
 * guarded by a database lock). New organisations get every tenant file when they are created.
 */
import { Client, getPool, ident, transaction } from '../db.ts';

const DB_DIR = new URL('../../db/', import.meta.url);
const LOCK_KEY = 727_011; // any constant; makes sure only one migration runs at a time

async function sqlFiles(sub: string): Promise<{ name: string; sql: string }[]> {
  const dir = new URL(`${sub}/`, DB_DIR);
  const names: string[] = [];
  for await (const e of Deno.readDir(dir)) if (e.isFile && e.name.endsWith('.sql')) names.push(e.name);
  names.sort();
  return Promise.all(names.map(async (name) => ({ name, sql: await Deno.readTextFile(new URL(name, dir)) })));
}

let tenantCache: { name: string; sql: string }[] | null = null;
export async function tenantFiles() {
  if (!tenantCache) tenantCache = await sqlFiles('tenant');
  return tenantCache;
}

/** Fills in {{schema}} and {{org_id}}. Both are checked first, so nothing else can get in. */
export function renderTenantSql(sql: string, schema: string, orgId: string) {
  if (!/^org_[a-z0-9_]{1,50}$/.test(schema)) throw new Error('Invalid schema name');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(orgId)) throw new Error('Invalid organisation id');
  return sql.replaceAll('{{schema}}', schema).replaceAll('{{org_id}}', orgId);
}

async function applyCluster(c: Client) {
  for (const f of await sqlFiles('cluster')) await c.query(f.sql);
  // The API's own login must be able to switch to the request roles (SET LOCAL ROLE …).
  const { rows } = await c.query(
    `select current_user as me,
            pg_has_role(current_user, 'service_role', 'SET') and pg_has_role(current_user, 'authenticated', 'SET') as ok`,
  );
  if (!rows[0].ok) await c.query(`grant anon, authenticated, service_role to ${ident(rows[0].me)}`);
  await c.query(`create table if not exists app_shared.schema_migrations (
    name text primary key, applied_at timestamptz not null default now())`);
}

async function applyPlatform(c: Client) {
  const done = new Set(
    (await c.query('select name from app_shared.schema_migrations')).rows.map((r: { name: string }) => r.name),
  );
  for (const f of await sqlFiles('platform')) {
    const key = `platform/${f.name}`;
    if (done.has(key)) continue;
    await c.query(f.sql);
    await c.query('insert into app_shared.schema_migrations (name) values ($1)', [key]);
    console.log(`[migrate] applied ${key}`);
  }
}

/** Applies the tenant files this organisation does not have yet. Runs in the caller's transaction. */
export async function applyTenant(c: Client, orgId: string, schema: string) {
  const done = new Set(
    (await c.query('select name from platform.tenant_migrations where org_id = $1', [orgId])).rows.map(
      (r: { name: string }) => r.name,
    ),
  );
  let applied = 0;
  for (const f of await tenantFiles()) {
    if (done.has(f.name)) continue;
    await c.query(renderTenantSql(f.sql, schema, orgId));
    await c.query('insert into platform.tenant_migrations (org_id, name) values ($1, $2)', [orgId, f.name]);
    applied++;
  }
  return applied;
}

/** Brings the cluster, the platform schema and every organisation up to date. */
export async function migrateAll({ log = console.log } = {}) {
  const lock = await getPool().connect();
  try {
    await lock.query('select pg_advisory_lock($1)', [LOCK_KEY]);
    await transaction(async (c) => {
      await applyCluster(c);
      await applyPlatform(c);
    });
    const { rows: orgs } = await lock.query(
      `select id, schema_name, slug from platform.organizations where status in ('active', 'suspended') order by created_at`,
    );
    for (const org of orgs) {
      // One transaction per organisation: if one fails, it is rolled back on its own and the run stops.
      const n = await transaction((c) => applyTenant(c, org.id, org.schema_name));
      if (n) log(`[migrate] ${org.slug}: applied ${n} file(s)`);
    }
    log(`[migrate] done (${orgs.length} organisations checked)`);
  } finally {
    await lock.query('select pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
    lock.release();
  }
}
