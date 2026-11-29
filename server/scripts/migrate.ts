/** deno task migrate — brings the database (platform + every organisation) up to date. */
import { migrateAll } from '../src/tenancy/migrate.ts';
import { closePool } from '../src/db.ts';

await migrateAll();
await closePool();
