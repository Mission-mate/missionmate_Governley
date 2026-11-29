/**
 * A small stand-in for the Supabase/PostgREST query builder, running plain SQL on our own
 * connection. It lets the existing, well-tested data adapter (supabase/functions/_shared/b44/
 * entities.js) run unchanged on the server: the adapter turns MongoDB-style filters into a
 * PostgREST "logic tree" string, and this file turns that string into a parameterised SQL
 * WHERE clause.
 *
 * Safety rules:
 *  - Only tables and columns listed in the schema map can be used (everything else is refused).
 *  - Names are quoted; values are ALWAYS passed as $1, $2, … parameters, never put in the SQL.
 *  - The statement runs inside the caller's transaction (asUser → row level security applies).
 */
import type { Client } from '../db.ts';

export interface TableMeta {
  table: string;
  columns: Record<string, string>; // column -> kind (text | number | boolean | date | timestamp | json | array)
}

type PgLikeError = { code?: string; message: string; details?: string | null; hint?: string | null };

const SAFE = /^[A-Za-z0-9_]+$/;
const OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'is', 'in', 'cs', 'match', 'imatch']);
const CMP: Record<string, string> = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

class BuildError extends Error {
  code = 'PGRST100';
}

// --------------------------------------------------------------------------- logic tree parsing

/** Splits a,b,(c,d),"e,f" at the top-level commas only. */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let inQ = false;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '\\') i++;
      else if (ch === '"') inQ = false;
      continue;
    }
    if (ch === '"') inQ = true;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
    if (depth < 0) throw new BuildError('Unbalanced parentheses in filter');
  }
  if (inQ || depth !== 0) throw new BuildError('Unbalanced quotes or parentheses in filter');
  out.push(s.slice(start));
  return out.filter((x) => x.length > 0);
}

/** A PostgREST value: "quoted \"text\"", or a bare word / number. */
function unquote(v: string): string {
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    let out = '';
    for (let i = 1; i < v.length - 1; i++) {
      if (v[i] === '\\' && i + 1 < v.length - 1) {
        out += v[i + 1];
        i++;
      } else out += v[i];
    }
    return out;
  }
  return v;
}

export class SqlContext {
  params: unknown[] = [];
  constructor(public meta: TableMeta) {}

  param(v: unknown) {
    this.params.push(v);
    return `$${this.params.length}`;
  }

  /** col | col->a->>b | _extra->>key  ->  quoted SQL, after checking the column exists. */
  ref(raw: string): { sql: string; base: string; path: boolean } {
    const parts = raw.split(/->>?/);
    const base = parts[0];
    if (!SAFE.test(base)) throw new BuildError(`Invalid column ${raw}`);
    if (base !== 'id' && !(base in this.meta.columns) && base !== '_extra') throw new BuildError(`Unknown column ${base}`);
    if (parts.length === 1) return { sql: `"${base}"`, base, path: false };
    // Rebuild the path with the exact arrows that were used.
    let sql = `"${base}"`;
    let rest = raw.slice(base.length);
    for (let i = 1; i < parts.length; i++) {
      const key = parts[i];
      if (!SAFE.test(key)) throw new BuildError(`Invalid field path ${raw}`);
      const arrow = rest.startsWith('->>') ? '->>' : '->';
      rest = rest.slice(arrow.length + key.length);
      sql += `${arrow}'${key}'`;
    }
    return { sql, base, path: true };
  }

  kind(base: string) {
    return base === 'id' ? 'text' : this.meta.columns[base] || (base === '_extra' ? 'json' : 'text');
  }

  condition(item: string): string {
    const dot = item.indexOf('.');
    if (dot <= 0) throw new BuildError(`Invalid filter ${item}`);
    const r = this.ref(item.slice(0, dot));
    let rest = item.slice(dot + 1);
    let neg = false;
    if (rest.startsWith('not.')) {
      neg = true;
      rest = rest.slice(4);
    }
    const dot2 = rest.indexOf('.');
    if (dot2 <= 0) throw new BuildError(`Invalid filter ${item}`);
    const op = rest.slice(0, dot2);
    const raw = rest.slice(dot2 + 1);
    if (!OPS.has(op)) throw new BuildError(`Operator ${op} is not supported`);
    const jsonCol = !r.path && ['json', 'array'].includes(this.kind(r.base));
    let sql: string;
    switch (op) {
      case 'is': {
        const v = raw.toLowerCase();
        if (v === 'null') sql = `${r.sql} is null`;
        else if (v === 'true' || v === 'false') sql = `${r.sql} is ${v}`;
        else throw new BuildError(`Invalid is value ${raw}`);
        if (neg) return sql.replace(/ is /, ' is not ');
        return sql;
      }
      case 'in': {
        if (!raw.startsWith('(') || !raw.endsWith(')')) throw new BuildError(`Invalid in list ${raw}`);
        const vals = splitTop(raw.slice(1, -1)).map(unquote);
        if (!vals.length) sql = 'false';
        else sql = `${r.sql} in (${vals.map((v) => (jsonCol ? `${this.param(v)}::jsonb` : this.param(v))).join(', ')})`;
        break;
      }
      case 'cs':
        sql = `${r.sql} @> ${this.param(unquote(raw))}::jsonb`;
        break;
      case 'match':
        sql = `${r.sql} ~ ${this.param(unquote(raw))}`;
        break;
      case 'imatch':
        sql = `${r.sql} ~* ${this.param(unquote(raw))}`;
        break;
      default:
        sql = `${r.sql} ${CMP[op]} ${this.param(unquote(raw))}${jsonCol ? '::jsonb' : ''}`;
    }
    return neg ? `not (${sql})` : sql;
  }

  item(item: string): string {
    for (const [prefix, joiner, negate] of [
      ['and(', ' and ', false],
      ['or(', ' or ', false],
      ['not.and(', ' and ', true],
      ['not.or(', ' or ', true],
    ] as const) {
      if (item.startsWith(prefix) && item.endsWith(')')) {
        const parts = splitTop(item.slice(prefix.length, -1)).map((p) => this.item(p));
        const inner = parts.length ? parts.map((p) => `(${p})`).join(joiner) : joiner === ' and ' ? 'true' : 'false';
        return negate ? `not (${inner})` : inner;
      }
    }
    return this.condition(item);
  }

  /** The argument of .or(): a comma list whose items are OR-ed together. */
  orList(tree: string): string {
    const parts = splitTop(tree).map((p) => `(${this.item(p)})`);
    return parts.length ? parts.join(' or ') : 'false';
  }
}

// --------------------------------------------------------------------------- builder

type Op = 'select' | 'insert' | 'update' | 'delete';

class QueryBuilder implements PromiseLike<any> {
  private op: Op = 'select';
  private cols = '*';
  private returning: string | null = null;
  private countExact = false;
  private head = false;
  private filters: ((ctx: SqlContext) => string)[] = [];
  private orders: { ref: string; asc: boolean; nullsFirst: boolean }[] = [];
  private from_?: number;
  private to_?: number;
  private lim?: number;
  private rows: Record<string, unknown>[] = [];
  private patch: Record<string, unknown> = {};

  constructor(private client: Client, private schema: string, private meta: TableMeta) {}

  select(cols = '*', opts: { count?: string; head?: boolean } = {}) {
    if (this.op === 'select') {
      this.cols = cols;
      this.countExact = opts.count === 'exact';
      this.head = !!opts.head;
    } else this.returning = cols;
    return this;
  }
  or(tree: string) {
    this.filters.push((ctx) => ctx.orList(tree));
    return this;
  }
  not(col: string, op: string, value: unknown) {
    if (op !== 'is' || value !== null) throw new BuildError('Only not(col, "is", null) is supported');
    this.filters.push((ctx) => `${ctx.ref(col).sql} is not null`);
    return this;
  }
  eq(col: string, value: unknown) {
    this.filters.push((ctx) => `${ctx.ref(col).sql} = ${ctx.param(value)}`);
    return this;
  }
  order(ref: string, opts: { ascending?: boolean; nullsFirst?: boolean } = {}) {
    this.orders.push({ ref, asc: opts.ascending !== false, nullsFirst: !!opts.nullsFirst });
    return this;
  }
  range(from: number, to: number) {
    this.from_ = from;
    this.to_ = to;
    return this;
  }
  limit(n: number) {
    this.lim = n;
    return this;
  }
  insert(rows: Record<string, unknown> | Record<string, unknown>[]) {
    this.op = 'insert';
    this.rows = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  update(patch: Record<string, unknown>) {
    this.op = 'update';
    this.patch = patch;
    return this;
  }
  delete() {
    this.op = 'delete';
    return this;
  }

  private columnList(ctx: SqlContext, cols: string) {
    if (cols.trim() === '*') return '*';
    return cols.split(',').map((c) => c.trim()).filter(Boolean).map((c) => ctx.ref(c).sql).join(', ');
  }

  private value(ctx: SqlContext, col: string, v: unknown) {
    const kind = ctx.kind(col);
    if (v === null || v === undefined) return 'null';
    if (kind === 'json' || kind === 'array') return `${ctx.param(JSON.stringify(v))}::jsonb`;
    // An object saved into a plain column is stored as its JSON text (what PostgREST did).
    if (typeof v === 'object' && !(v instanceof Date)) return ctx.param(JSON.stringify(v));
    return ctx.param(v);
  }

  private where(ctx: SqlContext) {
    const parts = this.filters.map((f) => `(${f(ctx)})`);
    return parts.length ? ` where ${parts.join(' and ')}` : '';
  }

  build(): { sql: string; params: unknown[] } {
    const ctx = new SqlContext(this.meta);
    const t = `"${this.schema}"."${this.meta.table}"`;
    let sql: string;
    if (this.op === 'select') {
      if (this.head && this.countExact) {
        sql = `select count(*)::bigint as count from ${t}${this.where(ctx)}`;
      } else {
        sql = `select ${this.columnList(ctx, this.cols)} from ${t}${this.where(ctx)}`;
        if (this.orders.length) {
          sql += ' order by ' +
            this.orders.map((o) => `${ctx.ref(o.ref).sql} ${o.asc ? 'asc' : 'desc'} nulls ${o.nullsFirst ? 'first' : 'last'}`).join(', ');
        }
        if (this.from_ !== undefined && this.to_ !== undefined) {
          sql += ` limit ${Math.max(0, Math.floor(this.to_ - this.from_ + 1))} offset ${Math.max(0, Math.floor(this.from_))}`;
        } else if (this.lim !== undefined) sql += ` limit ${Math.max(0, Math.floor(this.lim))}`;
      }
    } else if (this.op === 'insert') {
      if (!this.rows.length) throw new BuildError('Nothing to insert');
      const cols = [...new Set(this.rows.flatMap((r) => Object.keys(r)))];
      for (const c of cols) ctx.ref(c); // validates every column name
      if (!cols.length) {
        sql = `insert into ${t} default values`;
        if (this.rows.length > 1) throw new BuildError('Cannot insert several empty rows');
      } else {
        const values = this.rows.map((r) => `(${cols.map((c) => (c in r ? this.value(ctx, c, r[c]) : 'default')).join(', ')})`);
        sql = `insert into ${t} (${cols.map((c) => `"${c}"`).join(', ')}) values ${values.join(', ')}`;
      }
      sql += ` returning ${this.columnList(ctx, this.returning || '*')}`;
    } else if (this.op === 'update') {
      const cols = Object.keys(this.patch);
      if (!cols.length) throw new BuildError('Nothing to update');
      const set = cols.map((c) => `${ctx.ref(c).sql} = ${this.value(ctx, c, this.patch[c])}`).join(', ');
      sql = `update ${t} set ${set}${this.where(ctx)} returning ${this.columnList(ctx, this.returning || '*')}`;
    } else {
      sql = `delete from ${t}${this.where(ctx)} returning ${this.columnList(ctx, this.returning || 'id')}`;
    }
    return { sql, params: ctx.params };
  }

  async execute() {
    try {
      const { sql, params } = this.build();
      const res = await this.client.query(sql, params);
      if (this.op === 'select' && this.head && this.countExact) {
        return { data: null, error: null, status: 200, count: Number(res.rows[0]?.count ?? 0) };
      }
      return { data: res.rows, error: null, status: this.op === 'insert' ? 201 : 200, count: null };
    } catch (e) {
      const err = e as PgLikeError & { code?: string };
      return {
        data: null,
        error: { code: err.code, message: err.message, details: err.details ?? null, hint: err.hint ?? null },
        status: err.code === '42501' ? 403 : 400,
        count: null,
      };
    }
  }

  then<A = any, B = never>(onOk?: ((v: any) => A | PromiseLike<A>) | null, onErr?: ((e: any) => B | PromiseLike<B>) | null) {
    return this.execute().then(onOk, onErr);
  }
}

/**
 * The `supabase` object the entities adapter expects, bound to one organisation schema and one
 * open transaction. `tables` = schema map entries (entity -> { table, columns }).
 */
export function sqlClient(client: Client, schema: string, tables: Record<string, TableMeta>) {
  const byTable = new Map(Object.values(tables).map((m) => [m.table, m]));
  return {
    from(table: string) {
      const meta = byTable.get(table);
      if (!meta) throw new BuildError(`Unknown table ${table}`);
      return new QueryBuilder(client, schema, meta);
    },
  };
}
