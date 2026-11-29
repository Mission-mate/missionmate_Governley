// Small wrappers over node:assert (jsr.io is not reachable from every build machine).
import nodeAssert from 'node:assert/strict';

export const assert = (v: unknown, msg?: string) => nodeAssert.ok(v, msg);
export const assertEquals = (a: unknown, b: unknown, msg?: string) => nodeAssert.deepStrictEqual(a, b, msg);
export const assertRejects = (fn: () => Promise<unknown>, msg?: string) => nodeAssert.rejects(fn, msg);
export const assertMatch = (s: string, re: RegExp, msg?: string) => nodeAssert.match(s, re, msg);
