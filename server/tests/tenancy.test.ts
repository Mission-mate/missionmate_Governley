/**
 * Organisation isolation at the database level: the most important test in this project.
 * Even when the server asks for the "wrong" organisation's schema, the row level security
 * rules must return nothing and refuse every change.
 */
import { assert, assertEquals, assertRejects } from './assert.ts';
import { freshDatabase, setTestEnv, useWebLogin } from './helpers.ts';

setTestEnv();
const db = await freshDatabase();
const { migrateAll } = await import('../src/tenancy/migrate.ts');
const { createOrganization, addMember } = await import('../src/tenancy/provision.ts');
const { asUser, asService, query, one, transaction } = await import('../src/db.ts');

const actor = { type: 'super_admin' as const, email: 'root@example.com' };
let orgA: any, orgB: any;
let alice: any, bob: any, carol: any;

Deno.test({
  name: 'tenancy',
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    await t.step('migrations run from scratch and again without changes', async () => {
      await migrateAll({ log: () => {} });
      await migrateAll({ log: () => {} });
      await useWebLogin(db.url);
    });

    await t.step('create two organisations with all their tables', async () => {
      const t0 = Date.now();
      const a = await createOrganization({ name: 'Org A', slug: 'org-a', owners: ['alice@example.com'], admins: ['bob@example.com'] }, actor);
      const ms = Date.now() - t0;
      const b = await createOrganization({ name: 'Org B', slug: 'org-b', owners: ['carol@example.com'] }, actor);
      orgA = a.organization;
      orgB = b.organization;
      assertEquals(orgA.status, 'active');
      const tables = await one(
        `select count(*)::int as n from information_schema.tables where table_schema = $1`,
        [orgA.schema_name],
      );
      assertEquals(tables.n, 103);
      console.log(`    created org with ${tables.n} tables in ${ms} ms`);
      alice = await one(`select * from platform.users where email_lower = 'alice@example.com'`);
      bob = await one(`select * from platform.users where email_lower = 'bob@example.com'`);
      carol = await one(`select * from platform.users where email_lower = 'carol@example.com'`);
      const m = await query(`select role, status from platform.memberships where user_id = $1`, [alice.id]);
      assertEquals(m, [{ role: 'owner', status: 'invited' }]);
    });

    await t.step('a duplicate short name is refused', async () => {
      await assertRejects(() => createOrganization({ name: 'Again', slug: 'org-a', owners: ['x@example.com'] }, actor));
    });

    await t.step('members read and write their own organisation', async () => {
      const row = await asUser(alice, orgA.schema_name, async (c) => {
        const r = await c.query(`insert into "${orgA.schema_name}".grants (name) values ('Water project') returning *`);
        return r.rows[0];
      });
      assertEquals(row.created_by, 'alice@example.com');
      assertEquals(row.created_by_id, alice.id);
      const rows = await asUser(bob, orgA.schema_name, (c) => c.query(`select * from "${orgA.schema_name}".grants`).then((r) => r.rows));
      assertEquals(rows.length, 1);
    });

    await t.step('a member of org B sees nothing in org A and cannot change it', async () => {
      const s = orgA.schema_name;
      const rows = await asUser(carol, s, (c) => c.query(`select * from "${s}".grants`).then((r) => r.rows));
      assertEquals(rows.length, 0);
      const users = await asUser(carol, s, (c) => c.query(`select * from "${s}".users`).then((r) => r.rows));
      assertEquals(users.length, 0);
      await assertRejects(() => asUser(carol, s, (c) => c.query(`insert into "${s}".grants (name) values ('x')`)));
      const upd = await asUser(carol, s, (c) => c.query(`update "${s}".grants set name = 'hacked'`));
      assertEquals(upd.rowCount, 0);
      const del = await asUser(carol, s, (c) => c.query(`delete from "${s}".grants`));
      assertEquals(del.rowCount, 0);
    });

    await t.step('website requests cannot read platform tables or switch roles', async () => {
      const s = orgA.schema_name;
      await assertRejects(() => asUser(alice, s, (c) => c.query('select * from platform.sessions')));
      await assertRejects(() => asUser(alice, s, (c) => c.query('select * from platform.users')));
      await assertRejects(() => asUser(alice, s, (c) => c.query('set role service_role')));
      // Even "reset role" only gets back to the authenticator login, which has no rights at all.
      await assertRejects(() => asUser(alice, s, (c) => c.query('reset role').then(() => c.query('select * from platform.users'))));
      await assertRejects(() => asUser(alice, s, (c) => c.query('reset role').then(() => c.query(`select * from "${s}".grants`))));
      await assertRejects(() => asUser(alice, s, (c) => c.query(`create table "${s}".evil (id int)`)));
    });

    await t.step('owner rules: admins cannot touch owners; the last owner cannot be removed', async () => {
      const s = orgA.schema_name;
      // bob (admin) tries to demote alice (owner)
      await assertRejects(() => asUser(bob, s, (c) => c.query(`update "${s}".users set role = 'user' where id = $1`, [alice.id])));
      // bob tries to make himself owner
      await assertRejects(() => asUser(bob, s, (c) => c.query(`update "${s}".users set is_owner = true where id = $1`, [bob.id])));
      // alice (owner) cannot remove herself while she is the only owner
      await assertRejects(() => asUser(alice, s, (c) => c.query(`update "${s}".users set is_owner = false where id = $1`, [alice.id])));
      // a normal user cannot raise their own role
      await transaction((c) => addMember(c, orgA, { email: 'dave@example.com', role: 'user' }));
      const dave = await one(`select * from platform.users where email_lower = 'dave@example.com'`);
      await assertRejects(() => asUser(dave, s, (c) => c.query(`update "${s}".users set role = 'admin' where id = $1`, [dave.id])));
      // …but can change their own name
      const r = await asUser(dave, s, (c) => c.query(`update "${s}".users set first_name = 'Dave' where id = $1`, [dave.id]));
      assertEquals(r.rowCount, 1);
      // people cannot be added from the website, only through the server
      await assertRejects(() =>
        asUser(alice, s, (c) => c.query(`insert into "${s}".users (id, email) values ($1, 'x@example.com')`, [carol.id]))
      );
    });

    await t.step('membership index follows the organisation users table', async () => {
      const s = orgA.schema_name;
      await asUser(alice, s, (c) => c.query(`update "${s}".users set status = 'suspended' where id = $1`, [bob.id]));
      const m = await one(`select role, status from platform.memberships where user_id = $1 and org_id = $2`, [bob.id, orgA.id]);
      assertEquals(m, { role: 'admin', status: 'suspended' });
      // suspended -> no data any more
      const rows = await asUser(bob, s, (c) => c.query(`select * from "${s}".grants`).then((r) => r.rows));
      assertEquals(rows.length, 0);
      const audit = await query(`select action from platform.audit_log where org_id = $1 order by id`, [orgA.id]);
      assert(audit.some((a) => a.action === 'membership.changed'));
    });

    await t.step('a suspended organisation is closed for everyone', async () => {
      const s = orgA.schema_name;
      await query(`update platform.organizations set status = 'suspended' where id = $1`, [orgA.id]);
      const rows = await asUser(alice, s, (c) => c.query(`select * from "${s}".grants`).then((r) => r.rows));
      assertEquals(rows.length, 0);
      await query(`update platform.organizations set status = 'active' where id = $1`, [orgA.id]);
    });

    await t.step('a person blocked on the platform has no access anywhere', async () => {
      const s = orgA.schema_name;
      await query(`update platform.users set status = 'disabled' where id = $1`, [alice.id]);
      const rows = await asUser(alice, s, (c) => c.query(`select * from "${s}".grants`).then((r) => r.rows));
      assertEquals(rows.length, 0);
      await query(`update platform.users set status = 'active' where id = $1`, [alice.id]);
    });

    await t.step('service role (server code) can work in any organisation', async () => {
      const n = await asService(orgB.schema_name, (c) => c.query(`select count(*)::int as n from "${orgB.schema_name}".users`).then((r) => r.rows[0].n));
      assertEquals(n, 1);
    });

    await db.drop();
  },
});
