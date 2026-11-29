/**
 * deno task add-super-admin you@example.com
 *
 * Adds a super admin (one-time setup for the first one; after that, super admins can add
 * others in the panel). The person then signs in to the admin panel with this email in the
 * admin Cognito user pool (MFA required there).
 */
import { query, closePool } from '../src/db.ts';
import { normaliseEmail } from '../src/tenancy/provision.ts';

const email = normaliseEmail(Deno.args[0]);
const rows = await query(
  `insert into platform.super_admins (email, created_by) values ($1, 'command line')
   on conflict (email_lower) do nothing returning id`,
  [email],
);
await query(
  `insert into platform.audit_log (actor_type, action, target, details) values ('system', 'super_admin.added', $1, '{"via":"command line"}')`,
  [email],
);
console.log(rows.length ? `Added super admin ${email}` : `${email} is already a super admin`);
await closePool();
