/**
 * The shared entities adapter running on real Postgres through the SQL builder:
 * MongoDB-style filters, sorting, paging, counts, update operators and row level security.
 */
import { assert, assertEquals, assertRejects } from './assert.ts';
import { freshDatabase, setTestEnv, useWebLogin } from './helpers.ts';

setTestEnv();
const db = await freshDatabase();
const { migrateAll } = await import('../src/tenancy/migrate.ts');
const { createOrganization } = await import('../src/tenancy/provision.ts');
const { one } = await import('../src/db.ts');
const { callEntity } = await import('../src/data/entities.ts');
const { SqlContext } = await import('../src/data/sqlBuilder.ts');

Deno.test({
  name: 'entities on Postgres',
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    await migrateAll({ log: () => {} });
    await useWebLogin(db.url);
    const { organization: org } = await createOrganization(
      { name: 'Org', slug: 'ent-org', owners: ['owner@example.com'] },
      { type: 'system' },
    );
    const { organization: other } = await createOrganization(
      { name: 'Other', slug: 'ent-other', owners: ['other@example.com'] },
      { type: 'system' },
    );
    const owner = await one(`select id, email from platform.users where email_lower = 'owner@example.com'`);
    const outsider = await one(`select id, email from platform.users where email_lower = 'other@example.com'`);
    const E = (entity: string, method: string, ...args: unknown[]) => callEntity(owner, org.schema_name, entity, method, args);

    await t.step('create / get / update / delete', async () => {
      const r = await E('Grant', 'create', { name: 'Flood', status: 'Open', total_amount: 4, custom_thing: 'x' });
      assert(/^[0-9a-f]{24}$/.test(r.id));
      assertEquals(r.name, 'Flood');
      assertEquals(r.total_amount, 4);
      assertEquals(r.custom_thing, 'x'); // unknown field kept in _extra
      assert(!('_extra' in r));
      assert(typeof r.created_date === 'string' && r.created_date.includes('T'));
      const g = await E('Grant', 'get', r.id);
      assertEquals(g.name, 'Flood');
      const u = await E('Grant', 'update', r.id, { status: 'Closed' });
      assertEquals(u.status, 'Closed');
      assertEquals(u.custom_thing, 'x');
      await E('Grant', 'delete', r.id);
      await assertRejects(() => E('Grant', 'get', r.id));
    });

    await t.step('filters behave like MongoDB', async () => {
      await E('Grant', 'bulkCreate', [
        { name: 'A', status: 'Open', total_amount: 1, provider: 'P1' },
        { name: 'B', status: 'Closed', total_amount: 3, provider: 'P2' },
        { name: 'C', total_amount: 5 },
        { name: 'a,b (c) "d"', status: 'Open', provider: 'P1' },
      ]);
      const titles = (rows: any[]) => rows.map((r) => r.name).sort();
      assertEquals(titles(await E('Grant', 'filter', { status: 'Open' })), ['A', 'a,b (c) "d"']);
      assertEquals(titles(await E('Grant', 'filter', { status: { $ne: 'Open' } })), ['B', 'C']); // missing counts as "not equal"
      assertEquals(titles(await E('Grant', 'filter', { status: { $in: ['Closed'] } })), ['B']);
      assertEquals(titles(await E('Grant', 'filter', { status: { $nin: ['Open'] } })), ['B', 'C']);
      assertEquals(titles(await E('Grant', 'filter', { total_amount: { $gte: 3 } })), ['B', 'C']);
      assertEquals(titles(await E('Grant', 'filter', { provider: { $exists: false } })), ['C']);
      assertEquals(titles(await E('Grant', 'filter', { provider: { $ne: 'P1' } })), ['B', 'C']);
      assertEquals(titles(await E('Grant', 'filter', { name: { $regex: '^a', $options: 'i' } })), ['A', 'a,b (c) "d"']);
      assertEquals(titles(await E('Grant', 'filter', { $or: [{ name: 'A' }, { name: 'C' }] })), ['A', 'C']);
      assertEquals(titles(await E('Grant', 'filter', { $nor: [{ status: 'Open' }] })), ['B', 'C']);
      assertEquals(titles(await E('Grant', 'filter', { status: { $not: { $eq: 'Open' } } })), ['B', 'C']);
      assertEquals(titles(await E('Grant', 'filter', { name: 'a,b (c) "d"' })), ['a,b (c) "d"']);
      assertEquals(await E('Grant', 'count', { status: 'Open' }), 2);
    });

    await t.step('sorting puts empty values first going up, last going down', async () => {
      const up = await E('Grant', 'list', 'provider');
      assertEquals(up.map((r: any) => r.provider ?? null).slice(0, 1), [null]);
      const desc = await E('Grant', 'list', '-provider');
      assertEquals(desc.map((r: any) => r.provider ?? null).slice(-1), [null]);
      const down = await E('Grant', 'list', '-total_amount', 2);
      assertEquals(down.map((r: any) => r.total_amount), [5, 3]);
    });

    await t.step('array fields use contains', async () => {
      await E('Grant', 'create', { name: 'Team', provider_contacts: ['c1', 'c2'], start_date: '2026-01-31' });
      const mine = await E('Grant', 'filter', { provider_contacts: 'c1' });
      assertEquals(mine.length, 1);
      assertEquals(mine[0].start_date, '2026-01-31');
      assertEquals(mine[0].provider_contacts, ['c1', 'c2']);
      const none = await E('Grant', 'filter', { provider_contacts: 'nobody' });
      assertEquals(none.length, 0);
    });

    await t.step('update operators and many-row changes', async () => {
      const r = await E('Grant', 'create', { name: 'Counter', total_amount: 1 });
      await E('Grant', 'updateMany', { id: r.id }, { $inc: { total_amount: 2 } });
      assertEquals((await E('Grant', 'get', r.id)).total_amount, 3);
      const res = await E('Grant', 'updateMany', { status: 'Open' }, { $set: { internal_owner: 'Ann' } });
      assertEquals(res.updated, 2);
      const del = await E('Grant', 'deleteMany', { status: 'Closed' });
      assertEquals(del.deleted, 1);
    });

    await t.step('cursor pages', async () => {
      const p1 = await E('Grant', 'list', { sort: 'name', limit: 2 });
      assertEquals(p1.items.length, 2);
      assert(p1.has_more);
      const p2 = await E('Grant', 'list', { cursor: p1.next_cursor });
      assert(p2.items.length >= 1);
      assert(!p2.items.some((x: any) => p1.items.some((y: any) => y.id === x.id)));
    });

    await t.step('someone from another organisation gets nothing, even with the right ids', async () => {
      const r = await E('Grant', 'create', { name: 'Secret' });
      const asOutsider = (entity: string, method: string, ...args: unknown[]) =>
        callEntity(outsider, org.schema_name, entity, method, args);
      assertEquals((await asOutsider('Grant', 'list')).length, 0);
      await assertRejects(() => asOutsider('Grant', 'get', r.id));
      await assertRejects(() => asOutsider('Grant', 'update', r.id, { name: 'x' }));
      await assertRejects(() => asOutsider('Grant', 'delete', r.id));
      await assertRejects(() => asOutsider('Grant', 'create', { name: 'x' }));
      // and their own organisation still works for them
      const own = await callEntity(outsider, other.schema_name, 'Grant', 'create', [{ name: 'Mine' }]);
      assertEquals(own.name, 'Mine');
    });

    await t.step('unknown entities, methods, columns and broken filters are refused', async () => {
      await assertRejects(() => E('NotAThing', 'list'));
      await assertRejects(() => E('Grant', 'subscribe'));
      await assertRejects(() => E('Grant', 'filter', { 'bad key; drop table': 1 }));
      await assertRejects(() => E('Grant', 'list', 'name; drop table x'));
      const ctx = new SqlContext({ table: 'risks', columns: { name: 'text' } });
      await assertRejects(async () => ctx.orList('name.eq.1);drop table x;--'));
      await assertRejects(async () => ctx.orList('nope.eq.1'));
    });

    await t.step('User entity: people in this organisation', async () => {
      const me = await E('User', 'filter', { id: owner.id });
      assertEquals(me.length, 1);
      assertEquals(me[0].role, 'admin');
      assertEquals(me[0].is_owner, true);
      await assertRejects(() => E('User', 'create', { email: 'x@example.com' }));
    });

    await db.drop();
  },
});
