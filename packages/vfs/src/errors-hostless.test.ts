/**
 * A `VfsError` takes stack frames unless its realm is marked hostless: then it is the same real
 * `Error` with no frames. Each row loads a fresh copy of the module, as a second bundle would.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { types } from 'node:util';
import { afterEach, describe, expect, it, vi } from 'vitest';

const KEY = Symbol.for('rifty.realm.v1');
type Global = { [KEY]?: Record<PropertyKey, unknown> };
const g = globalThis as Global;

/** A fresh copy of the module, as another bundle of the realm holds one. */
async function copy(): Promise<typeof import('./errors.ts')> {
  vi.resetModules();
  return import('./errors.ts');
}

// The mark is for a realm's life; a row's mark ends with the row.
afterEach(() => {
  const record = g[KEY];
  if (record !== undefined) Reflect.deleteProperty(record, 'vfs.hostless');
});

const made = <T>(make: () => T): T => make();

describe('VfsError frames', () => {
  it('takes frames in a realm not marked', async () => {
    const { VfsError } = await copy();
    const e = made(function callerFrame() {
      return new VfsError('ENOENT', '/x');
    });
    expect(e.stack).toMatch(/^VfsError: ENOENT: \/x\n {4}at /);
    expect(e.stack).toContain('callerFrame');
  });

  it('takes none once any copy marks the realm hostless, and stays a real Error', async () => {
    const loud = await copy();
    const reference = new loud.VfsError('ENOENT', '/x', undefined, { cause: 1 });
    const marking = await copy();
    marking.markHostlessRealm();
    const { VfsError } = await copy();
    const limit = Error.stackTraceLimit;
    for (const Class of [VfsError, loud.VfsError]) {
      const e = made(function callerFrame() {
        return new Class('ENOENT', '/x', undefined, { cause: 1 });
      });
      expect(e.stack).toBe('VfsError: ENOENT: /x');
      expect(Error.stackTraceLimit).toBe(limit);
      expect(e).toBeInstanceOf(Class);
      expect(e).toBeInstanceOf(Error);
      expect((Error as unknown as { isError(v: unknown): boolean }).isError(e)).toBe(true);
      expect(types.isNativeError(e)).toBe(true);
      expect(Reflect.ownKeys(e)).toEqual(Reflect.ownKeys(reference));
      expect([e.code, e.path, e.message, e.cause]).toEqual(['ENOENT', '/x', 'ENOENT: /x', 1]);
      expect(structuredClone(e)).toMatchObject({ message: 'ENOENT: /x', stack: e.stack });
    }
  });

  it('keeps frames, and throws nothing, where `Error.stackTraceLimit` is read-only', async () => {
    const { VfsError, markHostlessRealm } = await copy();
    markHostlessRealm();
    const before = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit') as PropertyDescriptor;
    Object.defineProperty(Error, 'stackTraceLimit', { ...before, writable: false });
    try {
      const e = new VfsError('ENOENT', '/x');
      expect(e.stack).toMatch(/^VfsError: ENOENT: \/x\n {4}at /);
    } finally {
      Object.defineProperty(Error, 'stackTraceLimit', before);
    }
  });
});

/** Source files (no tests) under `dir`. */
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sources(path);
    const source =
      /\.tsx?$/.test(entry.name) && !/\.test\.|test-helper|test-fixture/.test(entry.name);
    return source ? [path] : [];
  });
}

describe('which realms are marked', () => {
  it('the COI Workbench owner only: no program starts there, its errors leave as fields', () => {
    const root = join(import.meta.dirname, '../../..');
    const marking = ['packages', 'apps', 'tools']
      .flatMap((top) => readdirSync(join(root, top)).map((name) => join(root, top, name)))
      .flatMap((pkg) => {
        try {
          return sources(join(pkg, 'src'));
        } catch {
          return [];
        }
      })
      .filter((file) => /\bmarkHostlessRealm\(\)/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(root, file));
    expect(marking.sort()).toEqual([
      'packages/vfs/src/errors.ts',
      'packages/workbench/src/workers/workbench-owner-bootstrap.ts',
    ]);
  });

  it('a program cannot start in one', async () => {
    const { assertProgramRealm, markHostlessRealm } = await copy();
    expect(() => assertProgramRealm()).not.toThrow();
    markHostlessRealm();
    expect(() => assertProgramRealm()).toThrow('A program cannot start in a hostless realm');
  });
});
