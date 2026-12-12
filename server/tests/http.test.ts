/**
 * End to end through HTTP: sign-in (with a fake Cognito), sessions and the 15-minute timeout,
 * CSRF protection, organisations and switching, the super admin API and server functions.
 */
import { assert, assertEquals, assertMatch } from './assert.ts';
import { freshDatabase, setTestEnv, useWebLogin } from './helpers.ts';
import { startFakeIdp } from './fakeIdp.ts';

const appIdp = await startFakeIdp('app-client', 'app-secret');
const adminIdp = await startFakeIdp('admin-client', 'admin-secret');
setTestEnv({
  OIDC_APP_ISSUER: appIdp.issuer,
  OIDC_APP_CLIENT_ID: 'app-client',
  OIDC_APP_CLIENT_SECRET: 'app-secret',
  OIDC_APP_DOMAIN: 'http://auth.test',
  OIDC_ADMIN_ISSUER: adminIdp.issuer,
  OIDC_ADMIN_CLIENT_ID: 'admin-client',
  OIDC_ADMIN_CLIENT_SECRET: 'admin-secret',
  OIDC_ADMIN_DOMAIN: 'http://admin-auth.test',
});
const db = await freshDatabase();
const { migrateAll } = await import('../src/tenancy/migrate.ts');
const { query, one } = await import('../src/db.ts');
const { buildApp } = await import('../src/app.ts');
const { knownSlugs, resolveSlug } = await import('../src/functions/loader.ts');
await migrateAll({ log: () => {} });
await useWebLogin(db.url);
const app = buildApp();

const APP = 'http://app.test';
const ADMIN = 'http://admin.test';

/** A browser: keeps cookies per host, sends Origin + the CSRF header like our website does. */
class Browser {
  jar = new Map<string, Map<string, string>>();
  cookies(host: string) {
    if (!this.jar.has(host)) this.jar.set(host, new Map());
    return this.jar.get(host)!;
  }
  async fetch(url: string, init: RequestInit & { csrf?: boolean; origin?: string | null; org?: string } = {}) {
    const u = new URL(url);
    const headers = new Headers(init.headers);
    const jar = this.cookies(u.host);
    if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    if (init.method && init.method !== 'GET') {
      if (init.origin !== null) headers.set('origin', init.origin ?? `${u.protocol}//${u.host}`);
      if (init.csrf !== false) headers.set('x-mm-csrf', '1');
      if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
    }
    if (init.org) headers.set('x-mm-org', init.org);
    const res = await app.request(url, { ...init, headers, redirect: 'manual' });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i);
      const value = pair.slice(i + 1);
      if (/Max-Age=0/i.test(sc)) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  }
  json(url: string, body: unknown, init: Record<string, unknown> = {}) {
    return this.fetch(url, { method: 'POST', body: JSON.stringify(body), ...init });
  }
}

async function signIn(b: Browser, realm: 'app' | 'admin', login: { sub: string; email: string; [k: string]: unknown }) {
  const base = realm === 'app' ? APP : ADMIN;
  const path = realm === 'app' ? '/api/auth' : '/api/admin-auth';
  const idp = realm === 'app' ? appIdp : adminIdp;
  const start = await b.fetch(`${base}${path}/login?return_to=/home`);
  assertEquals(start.status, 302);
  const auth = new URL(start.headers.get('location')!);
  assertEquals(auth.searchParams.get('prompt'), 'login');
  assertEquals(auth.searchParams.get('code_challenge_method'), 'S256');
  const code = idp.issueCode(login as any, auth.searchParams.get('nonce')!);
  return b.fetch(`${base}${path}/callback?code=${code}&state=${auth.searchParams.get('state')}`);
}

Deno.test({
  name: 'http',
  sanitizeResources: false,
  sanitizeOps: false,
  async fn(t) {
    const root = new Browser();
    let orgA = '', orgB = '';

    await t.step('super admin: only people on the list can sign in to the panel', async () => {
      const stranger = new Browser();
      const res = await signIn(stranger, 'admin', { sub: 'x1', email: 'nobody@example.com' });
      assertMatch(res.headers.get('location')!, /\/login\?error=not_super_admin/);
      await query(`insert into platform.super_admins (email) values ('root@example.com')`);
      const ok = await signIn(root, 'admin', { sub: 'admin-sub-1', email: 'root@example.com' });
      assertEquals(ok.headers.get('location'), `${ADMIN}/home`);
      const me = await root.fetch(`${ADMIN}/api/platform/me`);
      assertEquals(me.status, 200);
      // a different Cognito account with the same email cannot take over the super admin
      const other = new Browser();
      const res2 = await signIn(other, 'admin', { sub: 'admin-sub-2', email: 'root@example.com' });
      assertMatch(res2.headers.get('location')!, /error=identity_mismatch/);
    });

    await t.step('super admin creates two organisations', async () => {
      const r1 = await root.json(`${ADMIN}/api/platform/organizations`, {
        name: 'Org One',
        slug: 'one',
        owners: ['janidu@example.com'],
        admins: ['amy@example.com'],
      });
      assertEquals(r1.status, 201);
      orgA = (await r1.json()).organization.id;
      const r2 = await root.json(`${ADMIN}/api/platform/organizations`, { name: 'Org Two', slug: 'two', owners: ['zed@example.com'] });
      orgB = (await r2.json()).organization.id;
      // janidu is also a plain member of org two
      const add = await root.json(`${ADMIN}/api/platform/organizations/${orgB}/members`, { email: 'Janidu@Example.com', role: 'user' });
      assertEquals(add.status, 201);
      const stats = await (await root.fetch(`${ADMIN}/api/platform/stats`)).json();
      assertEquals(stats.organizations.total, 2);
      assertEquals(stats.people.total, 3);
      const detail = await (await root.fetch(`${ADMIN}/api/platform/organizations/${orgA}`)).json();
      assertEquals(detail.members.map((m: any) => m.role).sort(), ['admin', 'owner']);
      assert(!('schema_name' in detail.organization));
    });

    const jan = new Browser();
    await t.step('a person with several organisations signs in and lists them', async () => {
      const res = await signIn(jan, 'app', { sub: 'jan-sub', email: 'janidu@example.com', given_name: 'Janidu' });
      assertEquals(res.headers.get('location'), `${APP}/home`);
      const setCookie = res.headers.getSetCookie().join('\n');
      assertMatch(setCookie, /mm_session=[^;]+; Path=\/; HttpOnly; SameSite=Strict/);
      assertEquals(appIdp.revoked.includes('r-jan-sub'), true); // refresh token thrown away
      const me = await (await jan.fetch(`${APP}/api/me`)).json();
      assertEquals(me.user.email, 'janidu@example.com');
      assertEquals(me.organizations.map((o: any) => [o.name, o.role]), [['Org One', 'owner'], ['Org Two', 'user']]);
    });

    await t.step('open an organisation and use its data; switching shows the other one', async () => {
      const open = await jan.json(`${APP}/api/orgs/${orgA}/open`, {});
      assertEquals(open.status, 200);
      const meA = await (await jan.fetch(`${APP}/api/org/me`, { org: orgA })).json();
      assertEquals([meA.role, meA.is_owner, meA.status], ['admin', true, 'active']);
      const created = await jan.json(`${APP}/api/entities/Grant/create`, { args: [{ name: 'Only in One' }] }, { org: orgA });
      assertEquals(created.status, 200);
      const listA = await (await jan.json(`${APP}/api/entities/Grant/list`, { args: [] }, { org: orgA })).json();
      assertEquals(listA.data.map((g: any) => g.name), ['Only in One']);
      const listB = await (await jan.json(`${APP}/api/entities/Grant/list`, { args: [] }, { org: orgB })).json();
      assertEquals(listB.data, []);
      const meB = await (await jan.fetch(`${APP}/api/org/me`, { org: orgB })).json();
      assertEquals([meB.role, meB.is_owner], ['user', false]);
    });

    await t.step('no access to organisations you are not in', async () => {
      const amy = new Browser();
      await signIn(amy, 'app', { sub: 'amy-sub', email: 'amy@example.com' });
      const res = await amy.json(`${APP}/api/entities/Grant/list`, { args: [] }, { org: orgB });
      assertEquals(res.status, 403);
      const bad = await amy.json(`${APP}/api/entities/Grant/list`, { args: [] }, { org: 'not-a-uuid' });
      assertEquals(bad.status, 403);
      const none = await amy.json(`${APP}/api/entities/Grant/list`, { args: [] });
      assertEquals(none.status, 400);
    });

    await t.step('CSRF: wrong origin or missing header is blocked', async () => {
      const r1 = await jan.json(`${APP}/api/entities/Grant/list`, { args: [] }, { org: orgA, origin: 'https://evil.example' });
      assertEquals(r1.status, 403);
      const r2 = await jan.json(`${APP}/api/entities/Grant/list`, { args: [] }, { org: orgA, csrf: false });
      assertEquals(r2.status, 403);
      const r3 = await jan.json(`${APP}/api/entities/Grant/list`, { args: [] }, { org: orgA, origin: null });
      assertEquals(r3.status, 403);
    });

    await t.step('the app session does not work on the admin panel, and the other way round', async () => {
      const appCookie = jan.cookies('app.test').get('mm_session')!;
      const res = await app.request(`${ADMIN}/api/platform/stats`, { headers: { cookie: `mm_session=${appCookie}` } });
      assertEquals(res.status, 401);
      const res2 = await app.request(`${APP}/api/platform/stats`, { headers: { cookie: `mm_session=${appCookie}` } });
      assertEquals(res2.status, 404);
      const adminCookie = root.cookies('admin.test').get('mm_admin')!;
      const res3 = await app.request(`${APP}/api/me`, { headers: { cookie: `mm_admin=${adminCookie}` } });
      assertEquals(res3.status, 401);
    });

    await t.step('15 minutes without activity ends the session; background requests do not extend it', async () => {
      const b = new Browser();
      await signIn(b, 'app', { sub: 'jan-sub', email: 'janidu@example.com' });
      // 14 minutes idle: still fine, and a GET does not move the idle time
      await query(`update platform.sessions set last_activity_at = now() - interval '14 minutes' where user_id = (select id from platform.users where email_lower = 'janidu@example.com') and revoked_at is null`);
      assertEquals((await b.fetch(`${APP}/api/me`)).status, 200);
      const s1 = await (await b.fetch(`${APP}/api/session`)).json();
      assert(new Date(s1.idle_expires_at).getTime() - Date.now() < 2 * 60_000);
      // the person moves the mouse: ping pushes it back to 15 minutes
      const ping = await (await b.json(`${APP}/api/session/ping`, {})).json();
      assert(new Date(ping.idle_expires_at).getTime() - Date.now() > 14 * 60_000);
      // 16 minutes idle: signed out, and it stays signed out
      await query(`update platform.sessions set last_activity_at = now() - interval '16 minutes' where revoked_at is null and user_id = (select id from platform.users where email_lower = 'janidu@example.com')`);
      const expired = await b.fetch(`${APP}/api/me`);
      assertEquals(expired.status, 401);
      assertEquals((await expired.json()).error, 'session_expired');
      assertEquals((await b.json(`${APP}/api/session/ping`, {})).status, 401);
      assertEquals((await b.fetch(`${APP}/api/me`)).status, 401);
    });

    await t.step('sessions end after the maximum time even when active', async () => {
      const b = new Browser();
      await signIn(b, 'app', { sub: 'amy-sub', email: 'amy@example.com' });
      await query(`update platform.sessions set expires_at = now() - interval '1 second' where revoked_at is null and user_id = (select id from platform.users where email_lower = 'amy@example.com')`);
      assertEquals((await b.json(`${APP}/api/session/ping`, {})).status, 401);
    });

    await t.step('sign-in checks: stale sign-in, unverified email, replayed code, disabled person', async () => {
      const b = new Browser();
      const stale = await signIn(b, 'app', { sub: 's1', email: 'stale@example.com', auth_time: Math.floor(Date.now() / 1000) - 3600 });
      assertMatch(stale.headers.get('location')!, /error=login_not_fresh/);
      const unv = await signIn(b, 'app', { sub: 's2', email: 'amy@example.com', email_verified: false });
      assertMatch(unv.headers.get('location')!, /error=email_not_verified/);
      // a callback without the browser's own sign-in cookie is refused (login CSRF)
      const start = await b.fetch(`${APP}/api/auth/login`);
      const auth = new URL(start.headers.get('location')!);
      const code = appIdp.issueCode({ sub: 'jan-sub', email: 'janidu@example.com' }, auth.searchParams.get('nonce')!);
      const attacker = new Browser();
      const res = await attacker.fetch(`${APP}/api/auth/callback?code=${code}&state=${auth.searchParams.get('state')}`);
      assertMatch(res.headers.get('location')!, /error=login_expired/);
      // disabled by the super admin: signed out everywhere and cannot sign in
      const amy = await one(`select id from platform.users where email_lower = 'amy@example.com'`);
      const amyB = new Browser();
      await signIn(amyB, 'app', { sub: 'amy-sub', email: 'amy@example.com' });
      const dis = await root.fetch(`${ADMIN}/api/platform/people/${amy.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'disabled' }) });
      assertEquals(dis.status, 200);
      assertEquals((await amyB.fetch(`${APP}/api/me`)).status, 401);
      const again = await signIn(new Browser(), 'app', { sub: 'amy-sub', email: 'amy@example.com' });
      assertMatch(again.headers.get('location')!, /error=account_disabled/);
      await root.fetch(`${ADMIN}/api/platform/people/${amy.id}`, { method: 'PATCH', body: JSON.stringify({ status: 'active' }) });
    });

    await t.step('sign out ends the session on the server and gives the Cognito sign-out address', async () => {
      const b = new Browser();
      await signIn(b, 'app', { sub: 'jan-sub', email: 'janidu@example.com' });
      const out = await (await b.json(`${APP}/api/auth/logout`, {})).json();
      assertMatch(out.logout_url, /^http:\/\/auth\.test\/logout\?client_id=app-client&logout_uri=/);
      assertEquals((await b.fetch(`${APP}/api/me`)).status, 401);
    });

    await t.step('owners and admins: admins cannot remove owners; the last owner stays', async () => {
      const amy = new Browser();
      await signIn(amy, 'app', { sub: 'amy-sub', email: 'amy@example.com' });
      const jan2 = new Browser();
      await signIn(jan2, 'app', { sub: 'jan-sub', email: 'janidu@example.com' });
      const janId = (await (await jan2.fetch(`${APP}/api/me`)).json()).user.id;
      const r = await amy.json(`${APP}/api/entities/User/update`, { args: [janId, { role: 'user' }] }, { org: orgA });
      assertEquals(r.status, 403);
      const d = await amy.json(`${APP}/api/functions/adminUsers`, { action: 'delete', user_id: janId }, { org: orgA });
      assertEquals(d.status, 403);
      const last = await root.fetch(`${ADMIN}/api/platform/organizations/${orgA}/members/${janId}`, {
        method: 'PATCH',
        body: JSON.stringify({ role: 'admin' }),
      });
      assertEquals(last.status, 400);
    });

    await t.step('server functions run in the current organisation (Team Management invite)', async () => {
      const b = new Browser();
      await signIn(b, 'app', { sub: 'jan-sub', email: 'janidu@example.com' });
      const inv = await b.json(`${APP}/api/functions/adminUsers`, { action: 'invite', email: 'new@example.com', role: 'user', first_name: 'New' }, { org: orgA });
      assertEquals(inv.status, 200);
      const users = await (await b.json(`${APP}/api/entities/User/list`, { args: [] }, { org: orgA })).json();
      assert(users.data.some((u: any) => u.email === 'new@example.com' && u.status === 'invited'));
      // org two never sees it
      const usersB = await (await b.json(`${APP}/api/entities/User/list`, { args: [] }, { org: orgB })).json();
      assert(!usersB.data.some((u: any) => u.email === 'new@example.com'));
      // a plain member cannot invite
      const inv2 = await b.json(`${APP}/api/functions/adminUsers`, { action: 'invite', email: 'x@example.com' }, { org: orgB });
      assertEquals(inv2.status, 403);
    });

    await t.step('invitations: email + link; only the invited person can accept; resend, expiry', async () => {
      const { outbox } = await import('../src/email.ts');
      const tokenOf = (link: string) => link.split('/invite/')[1];
      const viaInvite = async (b: Browser, token: string, login: { sub: string; email: string }) => {
        const start = await b.fetch(`${APP}/api/auth/login?invite=${token}`);
        assertEquals(start.status, 302);
        const auth = new URL(start.headers.get('location')!);
        assertEquals(auth.searchParams.get('login_hint'), 'ivy@example.com');
        const code = appIdp.issueCode(login as any, auth.searchParams.get('nonce')!);
        return b.fetch(`${APP}/api/auth/callback?code=${code}&state=${auth.searchParams.get('state')}`);
      };

      // super admin creates an organisation with an owner: one email, one link
      const before = outbox.length;
      const r = await root.json(`${ADMIN}/api/platform/organizations`, { name: 'Org <Three> & Co', slug: 'three', owners: ['Ivy@Example.com'] });
      assertEquals(r.status, 201);
      const created = await r.json();
      const orgC = created.organization.id;
      assertEquals(created.invites.length, 1);
      assertEquals(created.invites[0].email_sent, true);
      assertMatch(created.invites[0].invite_link, /^http:\/\/app\.test\/invite\/[A-Za-z0-9_-]{43}$/);
      const token = tokenOf(created.invites[0].invite_link);
      assertEquals(outbox.length, before + 1);
      const mail = outbox[outbox.length - 1];
      assertEquals(mail.to, 'Ivy@Example.com'.toLowerCase());
      assertEquals(mail.subject, "[TEST] You're invited to join Org <Three> & Co on Missionmate");
      assert(mail.html!.includes(created.invites[0].invite_link));
      assert(mail.html!.includes('Org &lt;Three&gt; &amp; Co') && !mail.html!.includes('<Three>'));
      assert(mail.text.includes(created.invites[0].invite_link) && mail.text.includes('an owner'));

      // the link page learns only the organisation, the role and a masked email
      const info = await (await root.fetch(`${APP}/api/public/invites/${token}`)).json();
      assertEquals(info.state, 'valid');
      assertEquals(info.organization.name, 'Org <Three> & Co');
      assertEquals(info.role, 'owner');
      assertEquals(info.email_hint, 'iv***@example.com');
      assert(!JSON.stringify(info).includes('ivy@example.com'));
      assertEquals((await (await root.fetch(`${APP}/api/public/invites/not-a-real-token`)).json()).state, 'not_found');
      // the admin host does not serve it
      assertEquals((await root.fetch(`${ADMIN}/api/public/invites/${token}`)).status, 404);

      // someone else signs in from the link: they are signed in as themselves, nothing is accepted
      const bob = new Browser();
      const wrong = await viaInvite(bob, token, { sub: 'bob-sub', email: 'bob@example.com' });
      assertEquals(wrong.headers.get('location'), `${APP}/?invite=wrong_account`);
      const bobMe = await (await bob.fetch(`${APP}/api/me`)).json();
      assert(!bobMe.organizations.some((o: any) => o.id === orgC));
      assertEquals((await (await root.fetch(`${APP}/api/public/invites/${token}`)).json()).state, 'valid');

      // the invited person accepts and lands in the organisation
      const ivy = new Browser();
      const ok = await viaInvite(ivy, token, { sub: 'ivy-sub', email: 'ivy@example.com' });
      assertEquals(ok.headers.get('location'), `${APP}/?open=${orgC}`);
      const ivyMe = await (await ivy.fetch(`${APP}/api/me`)).json();
      assert(ivyMe.organizations.some((o: any) => o.id === orgC));
      assertEquals(ivyMe.last_org_id, orgC);
      assertEquals((await (await root.fetch(`${APP}/api/public/invites/${token}`)).json()).state, 'accepted');
      assertEquals((await ivy.json(`${APP}/api/orgs/${orgC}/open`, {})).status, 200);
      const ivyId = ivyMe.user.id;
      const again = await root.json(`${ADMIN}/api/platform/organizations/${orgC}/members/${ivyId}/resend`, {});
      assertEquals(again.status, 409);

      // adding a member: link returned; resending too soon is refused; a new link replaces the old one
      const add = await root.json(`${ADMIN}/api/platform/organizations/${orgC}/members`, { email: 'kim@example.com', role: 'admin' });
      assertEquals(add.status, 201);
      const added = await add.json();
      const kimId = added.member.id;
      const oldToken = tokenOf(added.invite_link);
      assertEquals((await root.json(`${ADMIN}/api/platform/organizations/${orgC}/members/${kimId}/resend`, {})).status, 429);
      await query(`update platform.invitations set created_at = now() - interval '2 minutes' where user_id = $1`, [kimId]);
      const resent = await root.json(`${ADMIN}/api/platform/organizations/${orgC}/members/${kimId}/resend`, {});
      assertEquals(resent.status, 200);
      const newToken = tokenOf((await resent.json()).invite_link);
      assert(newToken !== oldToken);
      assertEquals((await (await root.fetch(`${APP}/api/public/invites/${oldToken}`)).json()).state, 'revoked');
      assertEquals((await (await root.fetch(`${APP}/api/public/invites/${newToken}`)).json()).state, 'valid');

      // expired links cannot start a sign-in; the link page explains instead
      await query(`update platform.invitations set expires_at = now() - interval '1 minute' where user_id = $1`, [kimId]);
      assertEquals((await (await root.fetch(`${APP}/api/public/invites/${newToken}`)).json()).state, 'expired');
      const late = await new Browser().fetch(`${APP}/api/auth/login?invite=${newToken}`);
      assertEquals(late.headers.get('location'), `${APP}/invite/${newToken}`);

      // owners/admins inviting in the app send the same email, with their name, and get the link back
      const jb = new Browser();
      await signIn(jb, 'app', { sub: 'jan-sub', email: 'janidu@example.com' });
      const n = outbox.length;
      const inv = await jb.json(`${APP}/api/functions/adminUsers`, { action: 'invite', email: 'lee@example.com', role: 'admin' }, { org: orgA });
      assertEquals(inv.status, 200);
      const body = await inv.json();
      assertEquals(body.email_sent, true);
      assertMatch(body.invite_link, /^http:\/\/app\.test\/invite\//);
      assertEquals(outbox.length, n + 1);
      assert(outbox[outbox.length - 1].text.includes('has invited you to join Org One') && outbox[outbox.length - 1].text.includes('an admin'));
    });

    await t.step('every server function file loads, and a real one runs', async () => {
      const slugs = [...(await knownSlugs())];
      assert(slugs.length >= 44, `found ${slugs.length}`);
      const b = new Browser();
      await signIn(b, 'app', { sub: 'jan-sub', email: 'janidu@example.com' });
      const res = await b.json(`${APP}/api/functions/deleteMeeting`, {}, { org: orgA });
      assertEquals(res.status, 400); // "meeting_id is required" — the function itself answered
      const { registry } = await import('../src/functions/base44.ts');
      const { nativeFunctions } = await import('../src/functions/native.ts');
      const statuses: Record<string, number> = {};
      for (const s of slugs) {
        const r = await b.json(`${APP}/api/functions/${s}`, { __probe: true }, { org: orgA });
        statuses[s] = r.status;
        await r.body?.cancel();
        assert(registry.has(s) || s in nativeFunctions, `${s} did not load`);
      }
      console.log('    function probe statuses:', JSON.stringify(statuses));
      assertEquals(await resolveSlug('deleteMeeting'), 'delete-meeting');
      const unknown = await b.json(`${APP}/api/functions/evil`, {}, { org: orgA });
      assertEquals(unknown.status, 404);
    });

    await t.step('security headers on API responses', async () => {
      const res = await jan.fetch(`${APP}/api/me`);
      assertEquals(res.headers.get('cache-control'), 'no-store');
      assertEquals(res.headers.get('x-frame-options'), 'DENY');
      assertEquals(res.headers.get('x-content-type-options'), 'nosniff');
    });

    await appIdp.stop();
    await adminIdp.stop();
    await db.drop();
  },
});
