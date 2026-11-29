/**
 * The entity API used by the website: base44.entities.<Name>.<method>(…) in the browser becomes
 * POST /api/entities/<Name>/<method> with { args: [...] }, and runs here with the same shared
 * adapter the server functions use, inside one transaction as the signed-in person.
 */
// @ts-ignore plain JavaScript module shared with the browser
import { createEntities } from '../../../supabase/functions/_shared/b44/entities.js';
// @ts-ignore generated JavaScript
import { SCHEMA } from '../../../supabase/functions/_shared/b44/schema.generated.js';
import { asService, asUser, Client, DbUser } from '../db.ts';
import { HttpError } from '../http.ts';
import { sqlClient, TableMeta } from './sqlBuilder.ts';

export const ENTITY_SCHEMA = SCHEMA as Record<string, TableMeta & { required?: string[] }>;

/** Methods the website may call. (subscribe = live updates, handled separately.) */
export const ALLOWED_METHODS = new Set([
  'list',
  'filter',
  'get',
  'create',
  'bulkCreate',
  'update',
  'bulkUpdate',
  'delete',
  'deleteMany',
  'updateMany',
  'count',
  'aggregate',
  'upsert',
]);

/** Entities bound to an open transaction (as the person, or as service_role). */
export function entitiesFor(c: Client, schema: string, hooks: Record<string, unknown> = {}) {
  return createEntities({ supabase: sqlClient(c, schema, ENTITY_SCHEMA), schema: ENTITY_SCHEMA, hooks });
}

/** RegExp values cannot travel in JSON; the browser sends { $regex: source, $options: flags }. */
export async function callEntity(user: DbUser, schema: string, entity: string, method: string, args: unknown) {
  if (!Object.prototype.hasOwnProperty.call(ENTITY_SCHEMA, entity)) throw new HttpError(404, 'unknown_entity', `Unknown entity ${entity}`);
  if (!ALLOWED_METHODS.has(method)) throw new HttpError(400, 'unknown_method', `Method ${method} is not available`);
  const list = Array.isArray(args) ? args : [];
  if (list.length > 6) throw new HttpError(400, 'bad_args', 'Too many arguments');
  return asUser(user, schema, async (c) => {
    const ents = entitiesFor(c, schema);
    return await (ents as any)[entity][method](...list);
  });
}

/** Same, as trusted server code (used by server functions via asServiceRole). */
export function serviceEntities(schema: string, c: Client) {
  return entitiesFor(c, schema);
}

export { asService };
