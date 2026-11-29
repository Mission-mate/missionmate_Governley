/**
 * Loads the server functions from supabase/functions/<slug>/index.ts on first use and runs them
 * with an organisation context. A few functions are replaced by native versions that fit the
 * multi-organisation platform (see ./native.ts).
 */
// @ts-ignore shared JavaScript
import { functionSlug } from '../../../supabase/functions/_shared/b44/functionSlug.js';
import { bindContext, FnContext, registry, setLoadingSlug } from './base44.ts';
import { nativeFunctions } from './native.ts';
import { HttpError } from '../http.ts';

const FUNCTIONS_DIR = new URL('../../../supabase/functions/', import.meta.url);
let slugs: Set<string> | null = null;

export async function knownSlugs() {
  if (!slugs) {
    slugs = new Set(Object.keys(nativeFunctions));
    for await (const e of Deno.readDir(FUNCTIONS_DIR)) {
      if (e.isDirectory && /^[a-z0-9-]+$/.test(e.name)) slugs.add(e.name);
    }
  }
  return slugs;
}

let chain: Promise<unknown> = Promise.resolve();

async function load(slug: string) {
  if (nativeFunctions[slug]) return nativeFunctions[slug];
  if (!registry.has(slug)) {
    // One import at a time, so serve() knows which function it is registering.
    const job = chain.then(async () => {
      if (registry.has(slug)) return;
      setLoadingSlug(slug);
      try {
        await import(new URL(`${slug}/index.ts`, FUNCTIONS_DIR).href);
      } finally {
        setLoadingSlug(null);
      }
    });
    chain = job.catch(() => {});
    await job;
  }
  const entry = registry.get(slug);
  if (!entry) throw new HttpError(500, 'function_failed_to_load', `Function ${slug} did not register a handler`);
  return entry;
}

export async function resolveSlug(name: string) {
  const slug = String(functionSlug(String(name || '')));
  if (!/^[a-z0-9-]{1,80}$/.test(slug) || !(await knownSlugs()).has(slug)) {
    throw new HttpError(404, 'unknown_function', `Unknown function ${name}`);
  }
  return slug;
}

/** Runs a function. `input` is either the incoming Request (from the browser) or a JSON payload. */
export async function runFunction(name: string, ctx: FnContext, input: Request | unknown, opts: { requirePublic?: boolean } = {}) {
  const slug = await resolveSlug(name);
  const entry = await load(slug);
  if (opts.requirePublic && !entry.public) throw new HttpError(404, 'unknown_function', `Unknown function ${name}`);
  if (ctx.kind === 'anonymous' && !entry.public) throw new HttpError(401, 'unauthenticated', 'Please sign in again.');
  const req = input instanceof Request
    ? input
    : new Request(`http://internal/functions/${slug}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input ?? {}),
    });
  bindContext(req, ctx);
  try {
    return await entry.handler(req);
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (!status || status >= 500) console.error(`[functions] ${slug} failed`, error);
    return Response.json(
      { error: status && status < 500 ? (error as Error)?.message : 'Server error' },
      { status: status && status >= 400 ? status : 500 },
    );
  }
}
