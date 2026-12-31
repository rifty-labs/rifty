/**
 * A map beside a module is read from the tree the loader read the module from (Node has one tree): an
 * embedder's `createModuleLoader(vfs)` over a tree that is not the realm's mirror, never the mirror.
 */
import { MemoryFsSync, setSyncMirror, syncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../src/builtins/index.ts';
import { formatStackTrace } from '../../src/internal/error-stack-hook.ts';
import { createModuleLoader } from '../../src/module-loader/loader.ts';
import type { ModuleLoader } from '../../src/module-loader/loader.ts';
import * as maps from '../../src/source-maps/index.ts';

const map = (source: string) =>
  JSON.stringify({ version: 3, sources: [source], names: [], mappings: ';AACA' });
const LINK = '//# sourceMappingURL=a.js.map';
const CJS = `\nexports.make = () => new Error('x');\n${LINK}\n`;
const ESM = `\nexport const make = () => new Error('x');\n${LINK}\n`;

let realm: MemoryFsSync;
let own: MemoryFsSync;
let loader: ModuleLoader;
const realmMirror = syncMirror();
beforeEach(() => {
  realm = new MemoryFsSync();
  own = new MemoryFsSync();
  own.loadFixture({ '/lib/a.js.map': map('a.ts') });
  setSyncMirror(realm);
  loader = createModuleLoader(own, { cwd: '/lib' });
  maps.startSourceMaps(true);
});
afterEach(() => {
  maps.startSourceMaps(false);
  setSyncMirror(realmMirror);
});

const realmHook = Error.prepareStackTrace;
const place = (error: Error): string => {
  Error.prepareStackTrace = (e, trace) => formatStackTrace(e, trace);
  try {
    return /\(([^)]*)\)/.exec((error.stack as string).split('\n')[1] as string)?.[1] as string;
  } finally {
    Error.prepareStackTrace = realmHook;
  }
};
const sources = (file: string) => {
  const { findSourceMap } = loader.require('node:module', '/lib/entry.cjs') as {
    findSourceMap(url: string): { payload: { sources: string[] } } | undefined;
  };
  return findSourceMap(file)?.payload.sources ?? 'none';
};
type Made = { make(): Error };
const required = (file: string) => (loader.require(file, '/lib/entry.cjs') as Made).make();
const imported = async (file: string) =>
  ((await loader.import(file, '/lib/entry.mjs')) as Made).make();

describe('a map beside the module, loader tree ≠ realm mirror', () => {
  it('only in the loader’s tree: read there', async () => {
    own.loadFixture({ '/lib/b.js': CJS, '/lib/b.mjs': ESM });
    expect([place(required('./b.js')), sources('/lib/b.js')]).toEqual([
      '/lib/a.ts:2:1',
      ['file:///lib/a.ts'],
    ]);
    expect([place(await imported('./b.mjs')), sources('/lib/b.mjs')]).toEqual([
      '/lib/a.ts:2:1',
      ['file:///lib/a.ts'],
    ]);
  });

  it('another map at the path in the mirror: not that one', async () => {
    realm.loadFixture({ '/lib/a.js.map': map('other.ts') });
    own.loadFixture({ '/lib/b.js': CJS, '/lib/b.mjs': ESM });
    expect(place(required('./b.js'))).toBe('/lib/a.ts:2:1');
    expect(place(await imported('./b.mjs'))).toBe('/lib/a.ts:2:1');
    expect([sources('/lib/b.js'), sources('/lib/b.mjs')]).toEqual([
      ['file:///lib/a.ts'],
      ['file:///lib/a.ts'],
    ]);
  });

  it('only in the mirror: none, as a map not found', () => {
    own.rmSync('/lib/a.js.map');
    realm.loadFixture({ '/lib/a.js.map': map('other.ts') });
    own.loadFixture({ '/lib/b.js': CJS });
    expect([place(required('./b.js')), sources('/lib/b.js')]).toEqual([
      expect.stringMatching(/^\/lib\/b\.js:2:\d+$/),
      'none',
    ]);
  });

  it('the loader’s tree is the mirror (the Worker’s): read there', () => {
    setSyncMirror(own);
    own.loadFixture({ '/lib/b.js': CJS });
    expect([place(required('./b.js')), sources('/lib/b.js')]).toEqual([
      '/lib/a.ts:2:1',
      ['file:///lib/a.ts'],
    ]);
  });
});
