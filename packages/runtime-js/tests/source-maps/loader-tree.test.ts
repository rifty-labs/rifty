/**
 * A map beside a module is read from the tree the loader read the module from (Node has one tree): an
 * embedder's `createModuleLoader(vfs)` over a tree that is not the realm's mirror, never the mirror.
 */
import { MemoryFsSync, setSyncMirror, syncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../src/builtins/index.ts';
import { kept } from '../../src/internal/collected.test-helper.ts';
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

/** The map has no `sourcesContent`: the line is read from the source's file. */
describe('a source beside the map, loader tree ≠ realm mirror', () => {
  const text = (name: string) => `// 1\nassert.ok(${name} === 1);\n`;
  const CHECK = `const assert = require('node:assert'); exports.check = () => {
assert.ok(process.built === 1);
};
${LINK}
`;
  const QUOTED = 'The expression evaluated to a falsy value:\n\n  assert.ok(own === 1)\n';
  const message = (): string => {
    const { check } = loader.require('./b.js', '/lib/entry.cjs') as { check(): void };
    Error.prepareStackTrace = (e, trace) => formatStackTrace(e, trace);
    try {
      check();
      return 'no throw';
    } catch (error) {
      return (error as Error).message;
    } finally {
      Error.prepareStackTrace = realmHook;
    }
  };
  /** What `assert` quotes, and the line the fatal report has for the same place. */
  const lines = () => [message(), maps.mappedErrorSource('/lib/b.js', 2, 8)];
  const OWN = [QUOTED, '/lib/a.ts:2\nassert.ok(own === 1);\n^\n'];
  beforeEach(() => own.loadFixture({ '/lib/b.js': CHECK, '/lib/a.ts': text('own') }));

  it('another source at the path in the mirror: the loader’s own', () => {
    realm.loadFixture({ '/lib/a.ts': text('foreign') });
    expect(lines()).toEqual(OWN);
  });

  it('another map and another source in the mirror: the loader’s own', () => {
    realm.loadFixture({ '/lib/a.js.map': map('a.ts'), '/lib/a.ts': text('foreign') });
    expect(lines()).toEqual(OWN);
  });

  it('only in the mirror: no line, as a source not found', () => {
    own.rmSync('/lib/a.ts');
    realm.loadFixture({ '/lib/a.ts': text('foreign') });
    expect(lines()).toEqual(['false == true', undefined]);
  });

  it('the loader’s tree is the mirror (the Worker’s): read there', () => {
    setSyncMirror(own);
    expect(lines()).toEqual(OWN);
  });

  it('a map dropped by a reload does not hold the tree it was read from', async () => {
    const mapped = () => {
      const read = (path: string) => own.readFileBytesSync(path);
      maps.keepSourceMap('/lib/c.mjs', ESM, read);
      const found = maps.findSourceMap('/lib/c.mjs') as object;
      expect(maps.getSourceLine(found, 'file:///lib/a.ts', 1)).toBe('assert.ok(own === 1);');
      return [new WeakRef(read), new WeakRef(found)];
    };
    const held = mapped();
    maps.keepSourceMap('/lib/c.mjs', 'export {};', own.readFileBytesSync);
    expect(await kept(held)).toBe(0);
  });
});
