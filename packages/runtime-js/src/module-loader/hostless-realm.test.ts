/** A realm marked hostless (the COI Workbench owner's) starts no program: every loader refuses. */
import { MemoryFsSync, markHostlessRealm } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { createModuleLoader, createModuleLoaderWithBuiltinOverrides } from './loader.ts';

// The mark is for a realm's life; this row's ends with it.
afterEach(() => {
  const record = (globalThis as Record<symbol, Record<string, unknown> | undefined>)[
    Symbol.for('rifty.realm.v1')
  ];
  if (record !== undefined) Reflect.deleteProperty(record, 'vfs.hostless');
});

describe('a hostless realm', () => {
  it('makes no module loader', () => {
    expect(() => createModuleLoader(new MemoryFsSync())).not.toThrow();
    markHostlessRealm();
    expect(() => createModuleLoader(new MemoryFsSync())).toThrow(
      'A program cannot start in a hostless realm',
    );
    expect(() => createModuleLoaderWithBuiltinOverrides(new MemoryFsSync(), {}, new Map())).toThrow(
      'A program cannot start in a hostless realm',
    );
  });
});
