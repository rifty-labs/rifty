import { createModuleLoader, preloadTsconfigPaths } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';

function setup(files: Record<string, string>): ReturnType<typeof createModuleLoader> {
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  return createModuleLoader(vfs);
}

describe('CJS resolver — Node algorithm', () => {
  it('resolves explicit .js extension', () => {
    const loader = setup({
      '/app/main.js': "module.exports = require('./other.js');",
      '/app/other.js': 'module.exports = 42;',
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe(42);
  });

  it('resolves without extension', () => {
    const loader = setup({
      '/app/main.js': "module.exports = require('./other');",
      '/app/other.js': "module.exports = 'hello';",
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe('hello');
  });

  it('resolves directory via index.js', () => {
    const loader = setup({
      '/app/main.js': "module.exports = require('./dir');",
      '/app/dir/index.js': "module.exports = 'idx';",
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe('idx');
  });

  it('resolves directory via package.json main', () => {
    const loader = setup({
      '/app/main.js': "module.exports = require('./pkg');",
      '/app/pkg/package.json': '{"main": "./lib/entry.js"}',
      '/app/pkg/lib/entry.js': "module.exports = 'pkg-main';",
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe('pkg-main');
  });

  it('walks up node_modules', () => {
    const loader = setup({
      '/a/b/c/main.js': "module.exports = require('lib');",
      '/a/node_modules/lib/package.json': '{"main":"./index.js"}',
      '/a/node_modules/lib/index.js': "module.exports = 'lib-from-root';",
    });
    expect(loader.require('./a/b/c/main.js', '/entry.js')).toBe('lib-from-root');
  });

  it('uses nearer node_modules first', () => {
    const loader = setup({
      '/a/b/c/main.js': "module.exports = require('lib');",
      '/a/b/node_modules/lib/index.js': "module.exports = 'near';",
      '/a/node_modules/lib/index.js': "module.exports = 'far';",
    });
    expect(loader.require('./a/b/c/main.js', '/entry.js')).toBe('near');
  });

  it('resolves scoped package subpath', () => {
    const loader = setup({
      '/app/main.js': "module.exports = require('@scope/pkg/sub');",
      '/app/node_modules/@scope/pkg/package.json': '{"main":"./main.js"}',
      '/app/node_modules/@scope/pkg/sub.js': "module.exports = 'sub';",
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe('sub');
  });

  it('honours package.json exports (conditional, require)', () => {
    const loader = setup({
      '/app/main.js': "module.exports = require('lib');",
      '/app/node_modules/lib/package.json':
        '{"exports": {"require": "./cjs.js", "import": "./esm.mjs"}}',
      '/app/node_modules/lib/cjs.js': "module.exports = 'cjs';",
      '/app/node_modules/lib/esm.mjs': "export default 'esm';",
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe('cjs');
  });

  it('honours package.json exports subpath', () => {
    const loader = setup({
      '/app/main.js': "module.exports = require('lib/fp');",
      '/app/node_modules/lib/package.json': '{"exports": {"./fp": "./lib-fp.js"}}',
      '/app/node_modules/lib/lib-fp.js': "module.exports = 'fp';",
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe('fp');
  });

  it('throws ERR_PACKAGE_PATH_NOT_EXPORTED for missing subpath', () => {
    const loader = setup({
      '/app/main.js': "module.exports = require('lib/nope');",
      '/app/node_modules/lib/package.json': '{"exports": {"./ok": "./ok.js"}}',
      '/app/node_modules/lib/ok.js': "module.exports = 'ok';",
    });
    expect(() => loader.require('./main.js', '/app/entry.js')).toThrow(
      /PACKAGE_PATH_NOT_EXPORTED|exports/,
    );
  });

  it('resolves node: built-ins (M3 added support)', () => {
    const loader = setup({
      '/app/main.js': "module.exports = typeof require('node:path').join;",
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe('function');
  });

  it('throws MODULE_NOT_FOUND for unknown node: built-in', () => {
    const loader = setup({
      '/app/main.js': "module.exports = require('node:nonexistent');",
    });
    expect(() => loader.require('./main.js', '/app/entry.js')).toThrow(
      /MODULE_NOT_FOUND|nonexistent/,
    );
  });

  it('throws MODULE_NOT_FOUND for missing', () => {
    const loader = setup({
      '/app/main.js': "module.exports = require('./missing');",
    });
    expect(() => loader.require('./main.js', '/app/entry.js')).toThrow(/MODULE_NOT_FOUND|missing/);
  });

  it('require.resolve returns absolute path', () => {
    const loader = setup({
      '/app/main.js': "module.exports = require.resolve('./other');",
      '/app/other.js': 'module.exports = 1;',
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe('/app/other.js');
  });

  it('resolves .mjs explicitly', () => {
    const loader = setup({
      '/app/main.js': "module.exports = 'ok';",
      '/app/lib.mjs': 'export default 1;',
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe('ok');
  });

  it('loads JSON files', () => {
    const loader = setup({
      '/app/main.js': "module.exports = require('./data.json');",
      '/app/data.json': '{"hello":"world"}',
    });
    expect(loader.require('./main.js', '/app/entry.js')).toEqual({ hello: 'world' });
  });
});

describe('CJS — module semantics', () => {
  it('module.exports assignment replaces exports object', () => {
    const loader = setup({
      '/m.js': 'function foo() {} foo.bar = 1; module.exports = foo;',
    });
    const result = loader.require('./m.js', '/entry.js') as Record<string, unknown>;
    expect(typeof result).toBe('function');
    expect((result as { bar?: number }).bar).toBe(1);
  });

  it('exports shorthand works (named exports on `exports`)', () => {
    const loader = setup({
      '/m.js': 'exports.a = 1; exports.b = 2;',
    });
    expect(loader.require('./m.js', '/entry.js')).toMatchObject({ a: 1, b: 2 });
  });

  it('cycles: half-populated module visible', () => {
    const loader = setup({
      '/a.js':
        "exports.done = false; const b = require('./b'); exports.b = b; exports.done = true;",
      '/b.js': "const a = require('./a'); module.exports = { aDoneAtImport: a.done };",
    });
    const a = loader.require('./a.js', '/entry.js') as Record<string, unknown>;
    expect(a.done).toBe(true);
    expect(a.b).toMatchObject({ aDoneAtImport: false });
  });

  it('caches modules (single execution)', () => {
    const loader = setup({
      '/counter.js': 'let n = 0; module.exports = () => ++n;',
      '/main.js':
        "const a = require('./counter'); const b = require('./counter'); module.exports = [a(), b(), a === b];",
    });
    expect(loader.require('./main.js', '/entry.js')).toEqual([1, 2, true]);
  });

  it('__dirname / __filename are set', () => {
    const loader = setup({
      '/app/sub/m.js': 'module.exports = { dirname: __dirname, filename: __filename };',
    });
    expect(loader.require('./app/sub/m.js', '/entry.js')).toEqual({
      dirname: '/app/sub',
      filename: '/app/sub/m.js',
    });
  });

  it('require() of synchronous ESM returns the Node namespace facade', () => {
    const loader = setup({
      '/main.js': "module.exports = require('./esm.mjs');",
      '/esm.mjs': 'export default 1;',
    });
    expect(loader.require('./main.js', '/entry.js')).toMatchObject({
      __esModule: true,
      default: 1,
    });
  });
});

describe('TS extension resolution', () => {
  it('resolves foo.ts when foo.js is absent', () => {
    const loader = setup({
      '/app/foo.ts': 'export const x: number = 1;',
    });
    const resolved = loader.resolver.resolve('./foo', { fromFile: '/app/entry.ts', esm: true });
    expect(resolved.id).toBe('/app/foo.ts');
  });

  it('prefers foo.js over foo.ts when both exist (Node-deviation guard)', () => {
    const loader = setup({
      '/app/foo.js': "module.exports = 'js';",
      '/app/foo.ts': 'export const x: number = 1;',
    });
    const resolved = loader.resolver.resolve('./foo', { fromFile: '/app/entry.ts', esm: true });
    expect(resolved.id.endsWith('.js')).toBe(true);
    expect(resolved.id).toBe('/app/foo.js');
  });

  it('resolves a directory via index.ts', () => {
    const loader = setup({
      '/app/dir/index.ts': 'export const v: number = 7;',
    });
    const resolved = loader.resolver.resolve('./dir', { fromFile: '/app/entry.ts', esm: true });
    expect(resolved.id).toBe('/app/dir/index.ts');
  });

  it('detectKind: a .ts under {"type":"module"} classifies as esm', () => {
    const loader = setup({
      '/p/package.json': '{"type":"module"}',
      '/p/a.ts': 'export const a: number = 1;',
    });
    const resolved = loader.resolver.resolve('./a.ts', { fromFile: '/p/entry.ts', esm: true });
    expect(resolved.kind).toBe('esm');
  });

  it('detectKind: a .ts under a non-module package.json classifies as cjs', () => {
    const loader = setup({
      '/q/package.json': '{"name":"q"}',
      '/q/b.ts': 'export const b = 1;',
    });
    const resolved = loader.resolver.resolve('./b.ts', { fromFile: '/q/entry.js', esm: false });
    expect(resolved.kind).toBe('cjs');
  });

  it('a package that ships both index.ts and index.js still resolves index.js (Node parity)', () => {
    // Regression guard for ADR-0053 (decision 2): a real package shipping its
    // build artefact `index.js` alongside source `index.ts` and NO `exports`
    // field MUST still pick `.js` — Node never resolves bare `.ts`, so the
    // `.js` family ordering in INDEX_FILES is the safety property the "unchanged
    // for all existing consumers / vite path / conformance" merge claim rests on.
    // Asserts the EXECUTED export, not just the resolved id, so a kind/ordering
    // drift that resolved `.ts` here would surface as the wrong runtime value.
    const loader = setup({
      '/app/main.js': "module.exports = require('lib');",
      '/app/node_modules/lib/index.js': "module.exports = 'js-build';",
      '/app/node_modules/lib/index.ts': 'export const x: number = 1;',
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe('js-build');
    const resolved = loader.resolver.resolve('lib', { fromFile: '/app/main.js', esm: false });
    expect(resolved.id).toBe('/app/node_modules/lib/index.js');
  });
});

describe('declaration-file exclusion', () => {
  // review.md correctness-MAJOR: `.ts` entered DEFAULT_EXTENSIONS/INDEX_FILES with
  // no `.d.ts` exclusion, so a target shipping ONLY a declaration file resolved the
  // `.d.ts` and tried to EXECUTE it -> acorn SYNTAX_ERROR. Node's own strip-types
  // loaders deliberately skip `.d.ts`/`.d.cts`/`.d.mts` — they are types-only, never
  // runnable. The resolver must treat a `.d.ts` candidate as if it did not exist.

  it('does NOT resolve a subpath that ships only foo.d.ts', () => {
    // `./foo.d` makes `${base}.ts` === `foo.d.ts`; today that matched and resolved
    // the declaration file. After the fix it must MODULE_NOT_FOUND (no runnable file).
    const loader = setup({
      '/app/foo.d.ts': 'export interface Box { n: number }',
    });
    expect(() =>
      loader.resolver.resolve('./foo.d', { fromFile: '/app/entry.ts', esm: true }),
    ).toThrow(/MODULE_NOT_FOUND|Cannot find module/);
  });

  it('does NOT resolve an explicit ./foo.d.ts import as a runnable module', () => {
    // An explicit `.d.ts` specifier hits the `st.isFile` early-return in
    // resolveAsFileOrDir; that path must also reject declaration files.
    const loader = setup({
      '/app/foo.d.ts': 'export interface Box { n: number }',
    });
    expect(() =>
      loader.resolver.resolve('./foo.d.ts', { fromFile: '/app/entry.ts', esm: true }),
    ).toThrow(/MODULE_NOT_FOUND|Cannot find module/);
  });

  it('does NOT resolve a directory whose only index is index.d.ts', () => {
    // A package whose `main` (or directory index) lands on a declaration file must
    // not resolve it. Uses `main: "./index.d.ts"` so the candidate is reached and
    // rejected (rather than relying on INDEX_FILES, which carries no `.d.ts` entry).
    const loader = setup({
      '/app/main.ts': "import x from './pkg'; export const v = x;",
      '/app/pkg/package.json': '{"main":"./index.d.ts"}',
      '/app/pkg/index.d.ts': 'export interface Box { n: number }',
    });
    expect(() => loader.resolver.resolve('./pkg', { fromFile: '/app/main.ts', esm: true })).toThrow(
      /MODULE_NOT_FOUND|Cannot find module/,
    );
  });

  it('does NOT resolve a package exports target that points at a .d.ts', () => {
    // A real package can ship `"exports": { "./types": "./types.d.ts" }`; resolving
    // that subpath must not hand back the declaration file to be executed.
    const loader = setup({
      '/app/node_modules/lib/package.json': '{"exports":{"./types":"./types.d.ts"}}',
      '/app/node_modules/lib/types.d.ts': 'export interface Box { n: number }',
    });
    expect(() =>
      loader.resolver.resolve('lib/types', { fromFile: '/app/main.ts', esm: true }),
    ).toThrow(/MODULE_NOT_FOUND|Cannot find module/);
  });

  it('still resolves a sibling .js when the directory also carries a .d.ts', () => {
    // The exclusion must be surgical: a runnable `foo.js` next to a `foo.d.ts`
    // must still resolve (the `.d.ts` is skipped, the `.js` wins as before).
    const loader = setup({
      '/app/foo.js': "module.exports = 'js';",
      '/app/foo.d.ts': 'export interface Box { n: number }',
    });
    const resolved = loader.resolver.resolve('./foo', { fromFile: '/app/entry.ts', esm: true });
    expect(resolved.id).toBe('/app/foo.js');
  });
});

describe('exports subpath patterns — effect@4 / opencode-workspace shapes', () => {
  // These pin the EXACT `exports`-map shapes the opencode server graph leans on,
  // verified against the vendored tree (`effect@4.0.0-beta.66`, the
  // `@opencode-ai/*` workspace packages). The resolutions here are head-to-head
  // with real Node 24 (`createRequire(...).resolve(...)` on the same maps):
  //   effect: { "./unstable/http": "./dist/unstable/http/index.js",
  //             "./*": "./dist/*.js", "./internal/*": null, "./*/index": null }
  //   @opencode-ai/core: { "./*": "./src/*.ts" }
  // Each test reproduces a real specifier opencode emits and asserts the file the
  // resolver lands on, so a regression in subpath/wildcard/null-block handling
  // surfaces as a wrong target (or a missing block) rather than a silent boot.

  it('resolves an explicit deep subpath key (effect/unstable/http)', () => {
    // The exact key `./unstable/http` wins as a literal — not the `./*` wildcard.
    const loader = setup({
      '/app/main.mjs': "import * as http from 'effect/unstable/http'; export const v = http.x;",
      '/app/node_modules/effect/package.json': JSON.stringify({
        type: 'module',
        exports: { './unstable/http': './dist/unstable/http/index.js', './*': './dist/*.js' },
      }),
      '/app/node_modules/effect/dist/unstable/http/index.js': 'export const x = 1;',
    });
    const resolved = loader.resolver.resolve('effect/unstable/http', {
      fromFile: '/app/main.mjs',
      esm: true,
    });
    expect(resolved.id).toBe('/app/node_modules/effect/dist/unstable/http/index.js');
  });

  it('resolves a deep subpath via the catch-all "./*" wildcard (effect/unstable/http/HttpClientError)', () => {
    // No explicit `./unstable/http/HttpClientError` key exists; Node falls through
    // to `./*` -> `./dist/unstable/http/HttpClientError.js` (the `*` captures the
    // whole multi-segment tail). Verified against Node 24 on the real effect map.
    const loader = setup({
      '/app/main.mjs':
        "import * as e from 'effect/unstable/http/HttpClientError'; export const v = e.x;",
      '/app/node_modules/effect/package.json': JSON.stringify({
        type: 'module',
        exports: { './unstable/http': './dist/unstable/http/index.js', './*': './dist/*.js' },
      }),
      '/app/node_modules/effect/dist/unstable/http/HttpClientError.js': 'export const x = 2;',
    });
    const resolved = loader.resolver.resolve('effect/unstable/http/HttpClientError', {
      fromFile: '/app/main.mjs',
      esm: true,
    });
    expect(resolved.id).toBe('/app/node_modules/effect/dist/unstable/http/HttpClientError.js');
  });

  it('resolves a top-level module name via "./*" (effect/Effect, effect/Layer)', () => {
    const loader = setup({
      '/app/main.mjs': "import * as E from 'effect/Effect'; export const v = E.x;",
      '/app/node_modules/effect/package.json': JSON.stringify({
        type: 'module',
        exports: { '.': './dist/index.js', './*': './dist/*.js' },
      }),
      '/app/node_modules/effect/dist/Effect.js': 'export const x = 3;',
    });
    const resolved = loader.resolver.resolve('effect/Effect', {
      fromFile: '/app/main.mjs',
      esm: true,
    });
    expect(resolved.id).toBe('/app/node_modules/effect/dist/Effect.js');
  });

  it('resolves a scoped workspace package subpath to its .ts source ("./*": "./src/*.ts")', () => {
    // `@opencode-ai/core` ships NO build — `exports: { "./*": "./src/*.ts" }`
    // maps every subpath straight to TypeScript source. The resolver must land on
    // the `.ts` file (the transformSource hook strips it downstream). This is the
    // workspace-resolution shape the whole opencode graph rides on.
    const loader = setup({
      '/app/main.mjs': "import { Server } from '@opencode-ai/core/server/server';",
      '/app/node_modules/@opencode-ai/core/package.json': JSON.stringify({
        type: 'module',
        exports: { './*': './src/*.ts' },
      }),
      '/app/node_modules/@opencode-ai/core/src/server/server.ts':
        'export const Server: number = 1;',
    });
    const resolved = loader.resolver.resolve('@opencode-ai/core/server/server', {
      fromFile: '/app/main.mjs',
      esm: true,
    });
    expect(resolved.id).toBe('/app/node_modules/@opencode-ai/core/src/server/server.ts');
  });

  it('a more-specific null target blocks a path the catch-all "./*" would otherwise match (effect internal)', () => {
    // effect@4 declares `"./internal/*": null` AND `"./*": "./dist/*.js"`. Node
    // resolution picks the MOST-SPECIFIC matching pattern, so `effect/internal/x`
    // hits the null target and throws ERR_PACKAGE_PATH_NOT_EXPORTED — it must NOT
    // fall through to `./*` and leak `./dist/internal/x.js`. Verified against
    // Node 24: `require.resolve('effect/internal/effect')` -> PATH_NOT_EXPORTED.
    const loader = setup({
      '/app/main.mjs': "import 'effect/internal/secret';",
      '/app/node_modules/effect/package.json': JSON.stringify({
        type: 'module',
        // Key order mirrors the REAL effect@4 map: the catch-all `./*` is listed
        // BEFORE the `./internal/*` null block, so a first-match wildcard scan
        // (insertion order) leaks the internal file. Node ignores order and picks
        // the most-specific pattern — that is the contract under test.
        exports: { './*': './dist/*.js', './internal/*': null },
      }),
      // Present on disk so a wrong fall-through would actually resolve it.
      '/app/node_modules/effect/dist/internal/secret.js': 'export const leaked = true;',
    });
    expect(() =>
      loader.resolver.resolve('effect/internal/secret', { fromFile: '/app/main.mjs', esm: true }),
    ).toThrow(/PACKAGE_PATH_NOT_EXPORTED|not (defined|exported)/);
  });

  it('the most-specific wildcard wins when two patterns both match', () => {
    // `"./*/index": null` is more specific than `"./*"` for `foo/index`. Node
    // matches the longer-prefix/longer-suffix pattern first. Here the specific
    // pattern points at a REAL file (not null) so we can assert it actually wins,
    // independent of the null-block behaviour above.
    const loader = setup({
      '/app/main.mjs': "import * as m from 'pkg/feature/special'; export const v = m.x;",
      '/app/node_modules/pkg/package.json': JSON.stringify({
        type: 'module',
        // Generic `./*` listed FIRST so a first-match scan would wrongly pick it;
        // Node picks the more-specific `./*/special` regardless of order.
        exports: { './*': './dist/generic/*.js', './*/special': './dist/specific/*.js' },
      }),
      '/app/node_modules/pkg/dist/specific/feature.js': 'export const x = 9;',
      '/app/node_modules/pkg/dist/generic/feature/special.js': 'export const x = 0;',
    });
    const resolved = loader.resolver.resolve('pkg/feature/special', {
      fromFile: '/app/main.mjs',
      esm: true,
    });
    expect(resolved.id).toBe('/app/node_modules/pkg/dist/specific/feature.js');
  });
});

describe('ESM — import / export', () => {
  it('static default import', async () => {
    const loader = setup({
      '/a.mjs': "export default 'hi';",
      '/b.mjs': "import x from './a.mjs'; export const value = x + '!';",
    });
    const ns = await loader.import('./b.mjs', '/entry.mjs');
    expect(ns.value).toBe('hi!');
  });

  it('static named import + named export', async () => {
    const loader = setup({
      '/a.mjs': 'export const a = 1; export const b = 2;',
      '/main.mjs': "import { a, b } from './a.mjs'; export const sum = a + b;",
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.sum).toBe(3);
  });

  it('export with rename', async () => {
    const loader = setup({
      '/a.mjs': 'const inner = 7; export { inner as outer };',
      '/main.mjs': "import { outer } from './a.mjs'; export const v = outer;",
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.v).toBe(7);
  });

  it('namespace import', async () => {
    const loader = setup({
      '/a.mjs': 'export const a = 1; export const b = 2; export default 99;',
      '/main.mjs': "import * as A from './a.mjs'; export const value = A.a + A.b + A.default;",
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.value).toBe(102);
  });

  it('top-level await', async () => {
    const loader = setup({
      '/a.mjs': 'const x = await Promise.resolve(42); export const v = x;',
    });
    const ns = await loader.import('./a.mjs', '/entry.mjs');
    expect(ns.v).toBe(42);
  });

  it('dynamic import()', async () => {
    const loader = setup({
      '/a.mjs': "export const v = 'dyn';",
      '/main.mjs': "export const value = await (await import('./a.mjs')).v;",
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.value).toBe('dyn');
  });

  it('dynamic import() rejects symbol specifiers like Node', async () => {
    const loader = setup({
      '/main.mjs': "export const value = await import(Symbol('x'));",
    });
    await expect(loader.import('./main.mjs', '/entry.mjs')).rejects.toThrow(
      /Cannot convert a Symbol value to a string/,
    );
  });

  it('routes import() inside a runtime-built Function in ESM modules', async () => {
    const loader = setup({
      '/a.mjs': "export const v = 'runtime-function';",
      '/main.mjs':
        "const dyn = new Function('specifier', 'return import(specifier)'); export const value = (await dyn('./a.mjs')).v;",
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.value).toBe('runtime-function');
  });

  it('routes ESM import() despite helper-shaped local names', async () => {
    const loader = setup({
      '/a.mjs': "export const v = 'esm-helper-hygiene';",
      '/main.mjs': `
        const __import = () => Promise.resolve({ v: 'wrong' });
        export const value = (await import('./a.mjs')).v;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.value).toBe('esm-helper-hygiene');
  });

  it('keeps import.meta isolated from helper-shaped local names', async () => {
    const loader = setup({
      '/main.mjs': `
        const import_meta = { url: 'wrong' };
        export const local = import_meta.url;
        export const meta = import.meta.url;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.local).toBe('wrong');
    expect(ns.meta).toBe('file:///main.mjs');
  });

  it('exports correctly despite helper-shaped user bindings', async () => {
    const loader = setup({
      '/main.mjs': `
        export const __slots = { wrong: true };
        export const __rebuildExports = () => 'wrong';
        export const value = 1;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.__slots).toEqual({ wrong: true });
    expect(typeof ns.__rebuildExports).toBe('function');
    expect(ns.value).toBe(1);
  });

  it('uses collision-free ESM namespace temp names', async () => {
    const loader = setup({
      '/a.mjs': "export const v = 'namespace-temp-hygiene';",
      '/main.mjs': `
        const __m0 = { v: 'wrong' };
        import { v } from './a.mjs';
        export const local = __m0.v;
        export const value = v;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.local).toBe('wrong');
    expect(ns.value).toBe('namespace-temp-hygiene');
  });

  it('routes import() in runtime-built Function parameter initializers', async () => {
    const loader = setup({
      '/a.mjs': "export const v = 'runtime-function-param';",
      '/main.mjs': `
        const dyn = new Function('loaded = import("./a.mjs")', 'return loaded');
        export const value = (await dyn()).v;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.value).toBe('runtime-function-param');
  });

  it('routes runtime-built Function import() despite helper-shaped local names', async () => {
    const loader = setup({
      '/a.mjs': "export const v = 'runtime-function-hygiene';",
      '/main.mjs': `
        const dyn = new Function(
          'specifier',
          'var __riftyDynamicImport = () => Promise.resolve({ v: "wrong" }); return import(specifier)',
        );
        export const value = (await dyn('./a.mjs')).v;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.value).toBe('runtime-function-hygiene');
  });

  it('routes runtime-built Function import() when eval appears only as text in ESM', async () => {
    const loader = setup({
      '/a.mjs': "export const v = 'runtime-function-string-literal';",
      '/main.mjs': `
        const dyn = new Function(
          'specifier',
          'const note = "eval"; return import(specifier)',
        );
        export const value = (await dyn('./a.mjs')).v;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.value).toBe('runtime-function-string-literal');
  });

  it('does not reject ESM modules merely defining a Vite-shaped dynamic AsyncFunction evaluator', async () => {
    const loader = setup({
      '/main.mjs': `
        const AsyncFunction = async function() {}.constructor;
        export function compile(result) {
          return new AsyncFunction("ssrImport", '"use strict";' + result.code);
        }
        export const loaded = true;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.loaded).toBe(true);
  });

  it('does not reject ESM modules merely combining a Vite-shaped evaluator with dynamic eval', async () => {
    const loader = setup({
      '/main.mjs': `
        const AsyncFunction = async function() {}.constructor;
        export function compile(result) {
          return new AsyncFunction("ssrImport", '"use strict";' + result.code);
        }
        export function parse(value) {
          try {
            return (0, eval)(value);
          } catch {
            return undefined;
          }
        }
        export const loaded = true;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.loaded).toBe(true);
  });

  it('does not reject ESM modules merely combining lexical Function with unrelated dynamic eval', async () => {
    const loader = setup({
      '/main.mjs': `
        export function evalValue(rawValue) {
          const fn = new Function("return (" + rawValue + ")");
          return fn();
        }
        export function parse(value) {
          try {
            return (0, eval)(value);
          } catch {
            return undefined;
          }
        }
        export const loaded = true;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.loaded).toBe(true);
  });

  it('preserves native SyntaxError for runtime-built Function bodies without import() in ESM', async () => {
    const loader = setup({
      '/main.mjs': `
        let caught;
        try {
          new Function('return }');
        } catch (err) {
          caught = err;
        }
        export const name = caught?.name;
        export const isSyntaxError = caught instanceof SyntaxError;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.name).toBe('SyntaxError');
    expect(ns.isSyntaxError).toBe(true);
  });

  it('preserves native SyntaxError for invalid runtime-built Function bodies with constructor text but no import() in ESM', async () => {
    const loader = setup({
      '/main.mjs': `
        let caught;
        try {
          new Function('const constructor =');
        } catch (err) {
          caught = err;
        }
        export const name = caught?.name;
        export const isSyntaxError = caught instanceof SyntaxError;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.name).toBe('SyntaxError');
    expect(ns.isSyntaxError).toBe(true);
  });

  it('routes a direct eval literal import inside a runtime-built Function in ESM', async () => {
    const loader = setup({
      '/a.mjs': "export const v = 'routed-function-eval-import';",
      '/main.mjs': `
        const dyn = new Function('specifier', 'return eval("import(specifier)")');
        export const value = (await dyn('./a.mjs')).v;
      `,
    });
    await expect(loader.import('./main.mjs', '/entry.mjs')).resolves.toMatchObject({
      value: 'routed-function-eval-import',
    });
  });

  it('routes a direct ESM eval literal import through the module loader', async () => {
    const loader = setup({
      '/a.mjs': "export const v = 'routed-eval-import';",
      '/main.mjs': `
        const __import = () => Promise.resolve({ v: 'shadowed-helper' });
        export const value = (await eval("import('./a.mjs')")).v;
      `,
    });
    await expect(loader.import('./main.mjs', '/entry.mjs')).resolves.toMatchObject({
      value: 'routed-eval-import',
    });
  });

  it('routes import() with comments before parens inside ESM and runtime-built Function', async () => {
    const loader = setup({
      '/a.mjs': "export const v = 'comment-import';",
      '/main.mjs': `
        const dyn = new Function('specifier', 'return import/*function-comment*/(specifier)');
        export const direct = (await import/*direct-comment*/('./a.mjs')).v;
        export const viaFunction = (await dyn('./a.mjs')).v;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.direct).toBe('comment-import');
    expect(ns.viaFunction).toBe('comment-import');
  });

  it('keeps the routed lexical Function constructor observably Function-shaped', async () => {
    const loader = setup({
      '/a.mjs': "export const v = 'runtime-function-shape';",
      '/main.mjs': `
        const plain = new Function('return 1');
        const dyn = new Function('specifier', 'return import(specifier)');
        export const shape = {
          name: Function.name,
          length: Function.length,
          constructorPrototype: Object.getPrototypeOf(Function) === Function.prototype,
          plainInstance: plain instanceof Function,
          plainPrototype: Object.getPrototypeOf(plain) === Function.prototype,
          dynInstance: dyn instanceof Function,
          dynPrototype: Object.getPrototypeOf(dyn) === Function.prototype,
          value: (await dyn('./a.mjs')).v,
        };
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.shape).toEqual({
      name: 'Function',
      length: 1,
      constructorPrototype: true,
      plainInstance: true,
      plainPrototype: true,
      dynInstance: true,
      dynPrototype: true,
      value: 'runtime-function-shape',
    });
  });

  it('does not introduce non-Node async/generator constructor globals in ESM modules', async () => {
    const loader = setup({
      '/main.mjs': `
        export const asyncType = typeof AsyncFunction;
        export const generatorType = typeof GeneratorFunction;
        export const asyncGeneratorType = typeof AsyncGeneratorFunction;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns).toMatchObject({
      asyncType: 'undefined',
      generatorType: 'undefined',
      asyncGeneratorType: 'undefined',
    });
  });

  it('does not reject computed ESM global reads that are not Function', async () => {
    const loader = setup({
      '/main.mjs': `
        const processValue = globalThis["process"];
        const processKey = "process";
        const dynamicProcessValue = globalThis[processKey];
        export const hasProcess = typeof processValue;
        export const hasDynamicProcess = typeof dynamicProcessValue;
        export const functionName = Function.name;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.functionName).toBe('Function');
  });

  it('does not reject local ESM Function shadowing', async () => {
    const loader = setup({
      '/main.mjs': `
        let Function;
        Function = function LocalFunction() {};
        export const name = Function.name;
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.name).toBe('LocalFunction');
  });

  it('does not treat shadowed ESM Object or Reflect as global mutation helpers', async () => {
    const loader = setup({
      '/object.mjs': `
        const Object = { assign() {} };
        Object.assign(globalThis, { Function: function LocalObjectFunction() {} });
        export const name = Function.name;
      `,
      '/reflect.mjs': `
        const Reflect = { set() { return true; } };
        Reflect.set(globalThis, "Function", function LocalReflectFunction() {});
        export const name = Function.name;
      `,
    });
    await expect(loader.import('./object.mjs', '/entry.mjs')).resolves.toMatchObject({
      name: 'Function',
    });
    await expect(loader.import('./reflect.mjs', '/entry.mjs')).resolves.toMatchObject({
      name: 'Function',
    });
  });

  it('does not treat ESM this.Function as the global Function property', async () => {
    const loader = setup({
      '/main.mjs': `
        function readThis() {
          return this.Function.name;
        }
        export const name = readThis.call({ Function: function LocalThisFunction() {} });
      `,
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.name).toBe('LocalThisFunction');
  });

  it('loads absolute file:// URLs through the VFS resolver', async () => {
    const loader = setup({
      '/app/config one.mjs': 'export const answer = 42;',
    });
    const ns = await loader.import('file:///app/config%20one.mjs?mtime=123#hash', '/entry.mjs');
    expect(ns.answer).toBe(42);
  });

  it('live bindings via re-export', async () => {
    const loader = setup({
      '/counter.mjs': 'export let count = 0; export function inc() { count += 1; }',
      '/reexport.mjs': "export { count, inc } from './counter.mjs';",
      '/main.mjs':
        "import { count, inc } from './reexport.mjs'; export const before = count; inc(); inc(); export const after = count;",
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.before).toBe(0);
    expect(ns.after).toBe(2);
  });

  it('live bindings on direct named import', async () => {
    const loader = setup({
      '/state.mjs': "export let value = 'a'; export function setValue(v) { value = v; }",
      '/main.mjs':
        "import { value, setValue } from './state.mjs'; export const initial = value; setValue('b'); export const after = value;",
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.initial).toBe('a');
    expect(ns.after).toBe('b');
  });

  it('export * from re-exports all names', async () => {
    const loader = setup({
      '/a.mjs': 'export const a = 1; export const b = 2;',
      '/b.mjs': "export * from './a.mjs';",
      '/main.mjs': "import * as B from './b.mjs'; export const sum = B.a + B.b;",
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.sum).toBe(3);
  });

  it('ESM importing CJS gets default export', async () => {
    const loader = setup({
      '/c.js': "module.exports = { name: 'cjs', n: 5 };",
      '/main.mjs': "import mod from './c.js'; export const v = mod.name + ':' + mod.n;",
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.v).toBe('cjs:5');
  });

  it('export default of a function preserves name', async () => {
    const loader = setup({
      '/m.mjs': "export default function hello() { return 'hi'; }",
    });
    const ns = await loader.import('./m.mjs', '/entry.mjs');
    expect((ns.default as () => string)()).toBe('hi');
  });

  it('CJS↔ESM interop: ESM import of CJS without explicit default', async () => {
    const loader = setup({
      '/c.js': 'exports.a = 1; exports.b = 2;',
      '/main.mjs': "import * as C from './c.js'; export const sum = C.a + C.b;",
    });
    const ns = await loader.import('./main.mjs', '/entry.mjs');
    expect(ns.sum).toBe(3);
  });

  it('routes import() inside CJS modules through the VFS loader', async () => {
    const loader = setup({
      '/main.cjs': "exports.promise = import('./esm.mjs').then((m) => m.value);",
      '/esm.mjs': "export const value = 'routed';",
    });
    const cjs = loader.require('./main.cjs', '/entry.js') as { promise: Promise<unknown> };
    await expect(cjs.promise).resolves.toBe('routed');
  });

  it('CJS import() rejects symbol specifiers like Node', async () => {
    const loader = setup({
      '/main.cjs': "exports.promise = import(Symbol('x'));",
    });
    const cjs = loader.require('./main.cjs', '/entry.js') as { promise: Promise<unknown> };
    await expect(cjs.promise).rejects.toThrow(/Cannot convert a Symbol value to a string/);
  });

  it('routes CJS import() despite helper-shaped local names', async () => {
    const loader = setup({
      '/main.cjs': `
        var __riftyDynamicImport = () => Promise.resolve({ value: 'wrong' });
        exports.promise = import('./esm.mjs').then((m) => m.value);
      `,
      '/esm.mjs': "export const value = 'cjs-helper-hygiene';",
    });
    const cjs = loader.require('./main.cjs', '/entry.js') as { promise: Promise<unknown> };
    await expect(cjs.promise).resolves.toBe('cjs-helper-hygiene');
  });

  it('routes import() with comments before parens inside CJS modules', async () => {
    const loader = setup({
      '/main.cjs': "exports.promise = import/*cjs-comment*/('./esm.mjs').then((m) => m.value);",
      '/esm.mjs': "export const value = 'comment-routed';",
    });
    const cjs = loader.require('./main.cjs', '/entry.js') as { promise: Promise<unknown> };
    await expect(cjs.promise).resolves.toBe('comment-routed');
  });

  it('routes import() inside a runtime-built Function in CJS modules', async () => {
    const loader = setup({
      '/main.cjs':
        "const dyn = new Function('specifier', 'return import(specifier)'); exports.promise = dyn('./esm.mjs').then((m) => m.value);",
      '/esm.mjs': "export const value = 'function-routed';",
    });
    const cjs = loader.require('./main.cjs', '/entry.js') as { promise: Promise<unknown> };
    await expect(cjs.promise).resolves.toBe('function-routed');
  });

  it('routes CJS Function constructor import() despite helper-shaped local names', async () => {
    const loader = setup({
      '/main.cjs': `
        var __riftyFunction = function () {
          return () => Promise.resolve({ value: 'wrong' });
        };
        const dyn = new Function('specifier', 'return import(specifier)');
        exports.promise = dyn('./esm.mjs').then((m) => m.value);
      `,
      '/esm.mjs': "export const value = 'cjs-function-helper-hygiene';",
    });
    const cjs = loader.require('./main.cjs', '/entry.js') as { promise: Promise<unknown> };
    await expect(cjs.promise).resolves.toBe('cjs-function-helper-hygiene');
  });

  it('routes CJS Function constructor parameter import() through the VFS loader', async () => {
    const loader = setup({
      '/main.cjs': `
        const dyn = new Function('loaded = import("./esm.mjs")', 'return loaded');
        exports.promise = dyn().then((m) => m.value);
      `,
      '/esm.mjs': "export const value = 'cjs-function-param-routed';",
    });
    const cjs = loader.require('./main.cjs', '/entry.js') as { promise: Promise<unknown> };
    await expect(cjs.promise).resolves.toBe('cjs-function-param-routed');
  });

  it('routes runtime-built Function import() when eval appears only as text in CJS', async () => {
    const loader = setup({
      '/main.cjs': `
        const dyn = new Function('specifier', 'const note = "eval"; return import(specifier)');
        exports.promise = dyn('./esm.mjs').then((m) => m.value);
      `,
      '/esm.mjs': "export const value = 'cjs-function-string-literal';",
    });
    const cjs = loader.require('./main.cjs', '/entry.js') as { promise: Promise<unknown> };
    await expect(cjs.promise).resolves.toBe('cjs-function-string-literal');
  });

  it('does not reject CJS modules merely defining a dynamic derived Function evaluator', () => {
    const loader = setup({
      '/main.cjs': `
        const AsyncFunction = async function() {}.constructor;
        exports.compile = function compile(result) {
          return new AsyncFunction("ssrImport", '"use strict";' + result.code);
        };
        exports.loaded = true;
      `,
    });
    expect(loader.require('./main.cjs', '/entry.js')).toMatchObject({ loaded: true });
  });

  it('does not reject CJS modules merely combining a dynamic derived Function evaluator with dynamic eval', () => {
    const loader = setup({
      '/main.cjs': `
        const AsyncFunction = async function() {}.constructor;
        exports.compile = function compile(result) {
          return new AsyncFunction("ssrImport", '"use strict";' + result.code);
        };
        exports.parse = function parse(value) {
          try {
            return (0, eval)(value);
          } catch {
            return undefined;
          }
        };
        exports.loaded = true;
      `,
    });
    expect(loader.require('./main.cjs', '/entry.js')).toMatchObject({ loaded: true });
  });

  it('does not reject CJS modules merely combining lexical Function with unrelated dynamic eval', () => {
    const loader = setup({
      '/main.cjs': `
        exports.evalValue = function evalValue(rawValue) {
          const fn = new Function("return (" + rawValue + ")");
          return fn();
        };
        exports.parse = function parse(value) {
          try {
            return (0, eval)(value);
          } catch {
            return undefined;
          }
        };
        exports.loaded = true;
      `,
    });
    expect(loader.require('./main.cjs', '/entry.js')).toMatchObject({ loaded: true });
  });

  it('preserves native SyntaxError for runtime-built Function bodies without import() in CJS', () => {
    const loader = setup({
      '/main.cjs': `
        let caught;
        try {
          new Function('return }');
        } catch (err) {
          caught = err;
        }
        exports.name = caught?.name;
        exports.isSyntaxError = caught instanceof SyntaxError;
      `,
    });
    const cjs = loader.require('./main.cjs', '/entry.js') as {
      name: string;
      isSyntaxError: boolean;
    };
    expect(cjs.name).toBe('SyntaxError');
    expect(cjs.isSyntaxError).toBe(true);
  });

  it('preserves native SyntaxError for invalid runtime-built Function bodies with constructor text but no import() in CJS', () => {
    const loader = setup({
      '/main.cjs': `
        let caught;
        try {
          new Function('const constructor =');
        } catch (err) {
          caught = err;
        }
        exports.name = caught?.name;
        exports.isSyntaxError = caught instanceof SyntaxError;
      `,
    });
    const cjs = loader.require('./main.cjs', '/entry.js') as {
      name: string;
      isSyntaxError: boolean;
    };
    expect(cjs.name).toBe('SyntaxError');
    expect(cjs.isSyntaxError).toBe(true);
  });

  it('routes a direct eval literal import inside a runtime-built Function in CJS', async () => {
    const loader = setup({
      '/main.cjs': `
        const dyn = new Function('specifier', 'return eval("import(specifier)")');
        exports.promise = dyn('./esm.mjs').then((m) => m.value);
      `,
      '/esm.mjs': "export const value = 'routed-function-eval-import';",
    });
    const exports = loader.require('./main.cjs', '/entry.js') as { promise: Promise<string> };
    await expect(exports.promise).resolves.toBe('routed-function-eval-import');
  });

  it('routes a direct CJS eval literal import through the module loader', async () => {
    const loader = setup({
      '/main.cjs': 'exports.promise = eval("import(\'./esm.mjs\')").then((m) => m.value);',
      '/esm.mjs': "export const value = 'routed-eval-import';",
    });
    const exports = loader.require('./main.cjs', '/entry.js') as { promise: Promise<string> };
    await expect(exports.promise).resolves.toBe('routed-eval-import');
  });

  it('loads both branches of a Webpack-shaped lazy eval importer', async () => {
    const loader = setup({
      '/load-loader.cjs': `
        let importModule;
        module.exports = function loadLoader(loader) {
          if (loader.type === 'module') {
            if (importModule === undefined) {
              importModule = eval('(specifier) => import(specifier)');
            }
            return importModule(loader.path);
          }
          return require(loader.path);
        };
      `,
      '/common-loader.cjs': "module.exports = 'common-loader';",
      '/module-loader.mjs': "export const value = 'module-loader';",
    });
    const loadLoader = loader.require('./load-loader.cjs', '/entry.js') as (input: {
      type: string;
      path: string;
    }) => unknown;

    expect(loadLoader({ type: 'commonjs', path: './common-loader.cjs' })).toBe('common-loader');
    await expect(
      loadLoader({ type: 'module', path: './module-loader.mjs' }),
    ).resolves.toMatchObject({ value: 'module-loader' });
  });

  it('does not treat a shadowed CJS eval binding as the global evaluator', () => {
    const loader = setup({
      '/main.cjs': `
        const eval = (source) => source;
        module.exports = eval('(specifier) => import(specifier)');
      `,
    });
    expect(loader.require('./main.cjs', '/entry.js')).toBe('(specifier) => import(specifier)');
  });

  it('does not break CJS modules that shadow the global Function constructor', () => {
    const loader = setup({
      '/main.cjs': `
        const Function = () => 'local';
        exports.value = Function();
      `,
    });
    expect(loader.require('./main.cjs', '/entry.js')).toMatchObject({ value: 'local' });
  });

  it('rewrites only free CJS Function reads, not local params or property names', () => {
    const loader = setup({
      '/main.cjs': `
        function callLocal(Function) {
          return Function();
        }
        exports.local = callLocal(() => 'param');
        exports.property = ({ Function: 'property' }).Function;
        exports.shorthandName = ({ Function }).Function.name;
      `,
    });
    expect(loader.require('./main.cjs', '/entry.js')).toMatchObject({
      local: 'param',
      property: 'property',
      shorthandName: 'Function',
    });
  });

  it('does not rewrite CJS Function reads shadowed in switch cases or class static blocks', () => {
    const loader = setup({
      '/main.cjs': `
        switch (0) {
          case 0:
            const Function = () => 'switch-local';
            exports.switchValue = Function();
            break;
        }
        class Holder {
          static {
            const Function = () => 'static-local';
            exports.staticValue = Function();
          }
        }
      `,
    });
    expect(loader.require('./main.cjs', '/entry.js')).toMatchObject({
      switchValue: 'switch-local',
      staticValue: 'static-local',
    });
  });

  it('binds top-level CJS this to exports like Node', () => {
    const loader = setup({
      '/main.cjs': `
        this.Function = function ThisFunction() {};
        exports.name = Function.name;
        exports.thisName = exports.Function.name;
        exports.thisIsExports = this === exports;
      `,
    });
    expect(loader.require('./main.cjs', '/entry.js')).toMatchObject({
      name: 'Function',
      thisName: 'ThisFunction',
      thisIsExports: true,
    });
  });

  it('does not reject computed CJS global reads that are not Function', () => {
    const loader = setup({
      '/main.cjs': `
        const processValue = globalThis["process"];
        const processKey = "process";
        const dynamicProcessValue = globalThis[processKey];
        exports.hasProcess = typeof processValue;
        exports.hasDynamicProcess = typeof dynamicProcessValue;
        exports.functionName = Function.name;
      `,
    });
    expect(loader.require('./main.cjs', '/entry.js')).toMatchObject({
      functionName: 'Function',
    });
  });

  it('does not treat shadowed CJS Object or Reflect as global mutation helpers', () => {
    const loader = setup({
      '/object.cjs': `
        const Object = { assign() {} };
        Object.assign(globalThis, { Function: function LocalObjectFunction() {} });
        exports.name = Function.name;
      `,
      '/reflect.cjs': `
        const Reflect = { set() { return true; } };
        Reflect.set(globalThis, "Function", function LocalReflectFunction() {});
        exports.name = Function.name;
      `,
    });
    expect(loader.require('./object.cjs', '/entry.js')).toMatchObject({ name: 'Function' });
    expect(loader.require('./reflect.cjs', '/entry.js')).toMatchObject({ name: 'Function' });
  });

  it('does not introduce non-Node async/generator constructor globals in CJS modules', () => {
    const loader = setup({
      '/main.cjs': `
        exports.asyncType = typeof AsyncFunction;
        exports.generatorType = typeof GeneratorFunction;
        exports.asyncGeneratorType = typeof AsyncGeneratorFunction;
      `,
    });
    expect(loader.require('./main.cjs', '/entry.js')).toMatchObject({
      asyncType: 'undefined',
      generatorType: 'undefined',
      asyncGeneratorType: 'undefined',
    });
  });
});

// ADR-0066: tsconfig-style path aliases via the opt-in `paths` resolver option.
// Asserted through `loader.resolver.resolve(...).id` so the resolution algorithm
// is tested directly (no transform hook needed for the resolve step). This is
// rifty-specific behaviour (Node never resolves tsconfig paths) — a conformance
// case, not a parity case.
describe('tsconfig path aliases (ADR-0066)', () => {
  function resolveId(
    files: Record<string, string>,
    paths: Record<string, string | readonly string[]>,
    specifier: string,
    fromFile: string,
  ): string {
    const vfs = new MemoryFsSync();
    vfs.loadFixture(files);
    const loader = createModuleLoader(vfs, { paths });
    return loader.resolver.resolve(specifier, { fromFile, esm: true }).id;
  }

  function tsResolveId(
    files: Record<string, string>,
    specifier: string,
    fromFile: string,
    compilerOptions: ts.CompilerOptions,
    moduleResolution: ts.ModuleResolutionKind = ts.ModuleResolutionKind.Node10,
  ): string | undefined {
    const fileSet = new Set(Object.keys(files));
    const host: ts.ModuleResolutionHost = {
      fileExists: (path) => fileSet.has(path),
      readFile: (path) => files[path],
      directoryExists: (path) =>
        path === '/' || [...fileSet].some((file) => file.startsWith(`${path}/`)),
      realpath: (path) => path,
      getCurrentDirectory: () => '/',
      getDirectories: () => [],
      useCaseSensitiveFileNames: () => true,
    };
    return ts.resolveModuleName(
      specifier,
      fromFile,
      {
        ...compilerOptions,
        module:
          moduleResolution === ts.ModuleResolutionKind.Node16
            ? ts.ModuleKind.Node16
            : moduleResolution === ts.ModuleResolutionKind.NodeNext
              ? ts.ModuleKind.NodeNext
              : ts.ModuleKind.ESNext,
        moduleResolution,
      },
      host,
    ).resolvedModule?.resolvedFileName;
  }

  function autoTsconfigResolveId(
    files: Record<string, string>,
    specifier: string,
    fromFile: string,
  ): string | undefined {
    const vfs = new MemoryFsSync();
    vfs.loadFixture(files);
    const loader = createModuleLoader(vfs, { autoDiscoverTsconfigPaths: true });
    try {
      return loader.resolver.resolve(specifier, { fromFile, esm: false }).id;
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'MODULE_NOT_FOUND'
      ) {
        return undefined;
      }
      throw error;
    }
  }

  it('wildcard alias maps `@/x` onto the absolute target', () => {
    const id = resolveId(
      { '/proj/src/foo.js': 'export const x = 1;' },
      { '@/*': '/proj/src/*' },
      '@/foo',
      '/proj/app/main.ts',
    );
    expect(id).toBe('/proj/src/foo.js');
  });

  it('an alias wins in every CommonJS lookup: require, module.require, options.paths', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/src/foo.js': 'module.exports = 1;',
      '/proj/main.js':
        "module.exports = [require('@/foo'), module.require('@/foo'), require.resolve('@/foo', { paths: ['/other'] })];",
    });
    const loader = createModuleLoader(vfs, { paths: { '@/*': '/proj/src/*' } });
    expect(loader.require('./main.js', '/proj/entry.js')).toEqual([1, 1, '/proj/src/foo.js']);
  });

  it('resolves a `.ts` extension through an alias (ADR-0053 extension set)', () => {
    const id = resolveId(
      { '/proj/src/account/account.ts': 'export const Account = {};' },
      { '@/*': '/proj/src/*' },
      '@/account/account',
      '/proj/src/server/server.ts',
    );
    expect(id).toBe('/proj/src/account/account.ts');
  });

  it('matches TypeScript extension priority for path aliases when TS and JS siblings exist', () => {
    const files = {
      '/proj/src/foo.js': 'export const runtime = "js";',
      '/proj/src/foo.ts': 'export const runtime: "ts" = "ts";',
    };
    const paths = { '@/*': '/proj/src/*' };
    const gold = tsResolveId(files, '@/foo', '/proj/app.ts', {
      baseUrl: '/proj',
      paths: { '@/*': ['src/*'] },
    });
    expect(gold).toBe('/proj/src/foo.ts');
    expect(resolveId(files, paths, '@/foo', '/proj/app.ts')).toBe(gold);
  });

  it('matches TypeScript index-file priority for path aliases when TS and JS indexes exist', () => {
    const files = {
      '/proj/src/widget/index.js': 'export const runtime = "js";',
      '/proj/src/widget/index.ts': 'export const runtime: "ts" = "ts";',
    };
    const paths = { '@/*': '/proj/src/*' };
    const gold = tsResolveId(files, '@/widget', '/proj/app.ts', {
      baseUrl: '/proj',
      paths: { '@/*': ['src/*'] },
    });
    expect(gold).toBe('/proj/src/widget/index.ts');
    expect(resolveId(files, paths, '@/widget', '/proj/app.ts')).toBe(gold);
  });

  it('most-specific wildcard wins (longest static prefix)', () => {
    const files = {
      '/proj/src/other.js': 'export const a = 1;',
      '/proj/features/x.js': 'export const b = 2;',
    };
    const paths = { '@/*': '/proj/src/*', '@/feat/*': '/proj/features/*' };
    expect(resolveId(files, paths, '@/feat/x', '/proj/app.ts')).toBe('/proj/features/x.js');
    expect(resolveId(files, paths, '@/other', '/proj/app.ts')).toBe('/proj/src/other.js');
  });

  it('an exact (star-less) pattern outranks a wildcard', () => {
    const id = resolveId(
      {
        '/proj/src/special.js': 'export const wrong = 1;',
        '/proj/special-impl.js': 'export const right = 1;',
      },
      { '@/*': '/proj/src/*', '@/special': '/proj/special-impl.js' },
      '@/special',
      '/proj/app.ts',
    );
    expect(id).toBe('/proj/special-impl.js');
  });

  it('tries ordered candidate targets, first existing wins', () => {
    const id = resolveId(
      { '/proj/src/x.js': 'export const x = 1;' },
      { '@/*': ['/proj/missing/*', '/proj/src/*'] },
      '@/x',
      '/proj/app.ts',
    );
    expect(id).toBe('/proj/src/x.js');
  });

  it('off by default — a bare `@/foo` with no paths map is MODULE_NOT_FOUND', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/proj/src/foo.js': 'export const x = 1;' });
    const loader = createModuleLoader(vfs);
    expect(() => loader.resolver.resolve('@/foo', { fromFile: '/proj/app.ts', esm: true })).toThrow(
      /Cannot find module '@\/foo'/,
    );
  });

  it('no false positive — a real `@scope/pkg` still resolves via node_modules', () => {
    const id = resolveId(
      {
        '/proj/node_modules/@scope/pkg/package.json': '{"name":"@scope/pkg","main":"index.js"}',
        '/proj/node_modules/@scope/pkg/index.js': 'module.exports = 1;',
      },
      { '@/*': '/proj/src/*' },
      '@scope/pkg',
      '/proj/app.ts',
    );
    expect(id).toBe('/proj/node_modules/@scope/pkg/index.js');
  });

  it('alias match with no existing target falls through to MODULE_NOT_FOUND', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({ '/proj/src/present.js': 'export const x = 1;' });
    const loader = createModuleLoader(vfs, { paths: { '@/*': '/proj/src/*' } });
    expect(() =>
      loader.resolver.resolve('@/absent', { fromFile: '/proj/app.ts', esm: true }),
    ).toThrow(/Cannot find module '@\/absent'/);
  });

  it('auto-discovers JSONC tsconfig paths when enabled', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/tsconfig.json':
        '{\n' +
        '  // JSONC must be parsed by TypeScript, not JSON.parse.\n' +
        '  "compilerOptions": {\n' +
        '    "baseUrl": "src",\n' +
        '    "paths": { "@/*": ["*"] },\n' +
        '  },\n' +
        '}\n',
      '/proj/src/foo.ts': 'export const foo = 1;',
    });
    const loader = createModuleLoader(vfs, { autoDiscoverTsconfigPaths: true });
    expect(loader.resolver.resolve('@/foo', { fromFile: '/proj/src/app.ts', esm: true }).id).toBe(
      '/proj/src/foo.ts',
    );
  });

  it('does not parse malformed tsconfig for relative specifiers', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["src/*"] } ',
      '/proj/src/app.js': 'import { dep } from "./dep.js";',
      '/proj/src/dep.js': 'export const dep = 1;',
    });
    const loader = createModuleLoader(vfs, { autoDiscoverTsconfigPaths: true });

    expect(
      loader.resolver.resolve('./dep.js', { fromFile: '/proj/src/app.js', esm: true }).id,
    ).toBe('/proj/src/dep.js');
    let thrown: unknown;
    try {
      loader.resolver.resolve('@/dep', { fromFile: '/proj/src/app.js', esm: true });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      name: 'ModuleLoadError',
      code: 'TSCONFIG_PARSE_ERROR',
    });
  });

  it('throws TSCONFIG_PARSE_ERROR for a non-array tsconfig paths entry', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": "src/*" } } }',
      '/proj/src/app.js': 'import value from "@/dep";',
      '/proj/src/dep.js': 'export default 1;',
    });
    const loader = createModuleLoader(vfs, { autoDiscoverTsconfigPaths: true });

    let thrown: unknown;
    try {
      loader.resolver.resolve('@/dep', { fromFile: '/proj/src/app.js', esm: true });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      name: 'ModuleLoadError',
      code: 'TSCONFIG_PARSE_ERROR',
    });
  });

  it('throws TSCONFIG_PARSE_ERROR for non-string tsconfig paths targets', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": [123] } } }',
      '/proj/src/app.js': 'import value from "@/dep";',
      '/proj/src/dep.js': 'export default 1;',
    });
    const loader = createModuleLoader(vfs, { autoDiscoverTsconfigPaths: true });

    let thrown: unknown;
    try {
      loader.resolver.resolve('@/dep', { fromFile: '/proj/src/app.js', esm: true });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({
      name: 'ModuleLoadError',
      code: 'TSCONFIG_PARSE_ERROR',
    });
  });

  it('auto-discovers tsconfig baseUrl for bare specifiers without paths', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/tsconfig.json': '{ "compilerOptions": { "baseUrl": "src" } }',
      '/proj/src/lib.ts': 'export const lib = 1;',
    });
    const loader = createModuleLoader(vfs, { autoDiscoverTsconfigPaths: true });
    expect(loader.resolver.resolve('lib', { fromFile: '/proj/src/app.ts', esm: true }).id).toBe(
      '/proj/src/lib.ts',
    );
  });

  it('matches TypeScript extension priority for tsconfig baseUrl when TS and JS siblings exist', () => {
    const files = {
      '/proj/tsconfig.json': '{ "compilerOptions": { "baseUrl": "src" } }',
      '/proj/src/lib.js': 'export const runtime = "js";',
      '/proj/src/lib.ts': 'export const runtime: "ts" = "ts";',
    };
    const gold = tsResolveId(files, 'lib', '/proj/src/app.ts', { baseUrl: '/proj/src' });
    expect(gold).toBe('/proj/src/lib.ts');
    const vfs = new MemoryFsSync();
    vfs.loadFixture(files);
    const loader = createModuleLoader(vfs, { autoDiscoverTsconfigPaths: true });
    expect(loader.resolver.resolve('lib', { fromFile: '/proj/src/app.ts', esm: true }).id).toBe(
      gold,
    );
  });

  const baseUrlGrammarCases = [
    { specifier: 'plain', candidate: '/proj/src/plain.ts', resolves: true },
    { specifier: 'file:/single', candidate: '/proj/src/file:/single.ts', resolves: true },
    { specifier: 'FiLe:/case', candidate: '/proj/src/FiLe:/case.ts', resolves: true },
    { specifier: 'file:opaque', candidate: '/proj/src/file:opaque.ts', resolves: true },
    { specifier: 'data:text', candidate: '/proj/src/data:text.ts', resolves: true },
    { specifier: 'DaTa:text', candidate: '/proj/src/DaTa:text.ts', resolves: true },
    { specifier: 'C:relative', candidate: '/proj/src/C:relative.ts', resolves: true },
    { specifier: 'nested/../plain', candidate: '/proj/src/plain.ts', resolves: true },
    { specifier: 'file:///rooted', candidate: '/proj/src/file:/rooted.ts', resolves: false },
    { specifier: 'FiLe:///case', candidate: '/proj/src/FiLe:/case.ts', resolves: false },
    {
      specifier: 'data://host/rooted',
      candidate: '/proj/src/data:/host/rooted.ts',
      resolves: false,
    },
    { specifier: 'DaTa://host/case', candidate: '/proj/src/DaTa:/host/case.ts', resolves: false },
    {
      specifier: 'custom://host/rooted',
      candidate: '/proj/src/custom:/host/rooted.ts',
      resolves: false,
    },
    { specifier: 'C:/drive', candidate: '/proj/src/C:/drive.ts', resolves: false },
    { specifier: 'C:\\drive', candidate: '/proj/src/C:\\drive.ts', resolves: false },
    { specifier: 'C:', candidate: '/proj/src/C:.ts', resolves: false },
    {
      specifier: '\\\\server\\share\\unc',
      candidate: '/proj/src/\\\\server\\share\\unc.ts',
      resolves: false,
    },
    { specifier: '\\rooted', candidate: '/proj/src/\\rooted.ts', resolves: false },
    {
      specifier: '//server/share/unc',
      candidate: '/proj/src/server/share/unc.ts',
      resolves: false,
    },
    { specifier: './local', candidate: '/proj/src/local.ts', resolves: false },
    { specifier: '../parent', candidate: '/proj/src/parent.ts', resolves: false },
    { specifier: '.\\local', candidate: '/proj/src/.\\local.ts', resolves: false },
    { specifier: '..\\parent', candidate: '/proj/src/..\\parent.ts', resolves: false },
  ] as const;

  const moduleResolutionModes = [
    ts.ModuleResolutionKind.Classic,
    ts.ModuleResolutionKind.Node10,
    ts.ModuleResolutionKind.Node16,
    ts.ModuleResolutionKind.NodeNext,
    ts.ModuleResolutionKind.Bundler,
  ] as const;

  it.each(baseUrlGrammarCases)(
    'matches TypeScript baseUrl path grammar for "$specifier"',
    ({ specifier, candidate, resolves }) => {
      const files = {
        '/proj/tsconfig.json': '{ "compilerOptions": { "baseUrl": "src" } }',
        [candidate]: 'export const value = 1;',
      };
      const expected = resolves ? candidate : undefined;

      for (const moduleResolution of moduleResolutionModes) {
        expect(
          tsResolveId(files, specifier, '/proj/app.ts', { baseUrl: '/proj/src' }, moduleResolution),
          ts.ModuleResolutionKind[moduleResolution],
        ).toBe(expected);
      }

      expect(autoTsconfigResolveId(files, specifier, '/proj/app.ts')).toBe(expected);
    },
  );

  it('falls back to tsconfig baseUrl when paths exist but no pattern matches', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/tsconfig.json':
        '{ "compilerOptions": { "baseUrl": "src", "paths": { "@/*": ["aliases/*"] } } }',
      '/proj/src/lib.ts': 'export const lib = 1;',
      '/proj/src/aliases/foo.ts': 'export const foo = 1;',
    });
    const loader = createModuleLoader(vfs, { autoDiscoverTsconfigPaths: true });
    expect(loader.resolver.resolve('@/foo', { fromFile: '/proj/src/app.ts', esm: true }).id).toBe(
      '/proj/src/aliases/foo.ts',
    );
    expect(loader.resolver.resolve('lib', { fromFile: '/proj/src/app.ts', esm: true }).id).toBe(
      '/proj/src/lib.ts',
    );
  });

  it('does not fall back to tsconfig baseUrl after a matched paths pattern misses', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/tsconfig.json':
        '{ "compilerOptions": { "baseUrl": "src", "paths": { "@/*": ["aliases/*"] } } }',
      '/proj/src/@/miss.ts': 'export const wrong = 1;',
      '/proj/node_modules/@/miss/package.json': '{"name":"@/miss","exports":"./index.js"}',
      '/proj/node_modules/@/miss/index.js': 'export const pkg = 1;',
    });
    const loader = createModuleLoader(vfs, { autoDiscoverTsconfigPaths: true });
    expect(loader.resolver.resolve('@/miss', { fromFile: '/proj/src/app.ts', esm: true }).id).toBe(
      '/proj/node_modules/@/miss/index.js',
    );
  });

  it('auto-discovery follows extends and resolves inherited targets from the owning config', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/tsconfig.json': '{ "extends": "../configs/base.json" }',
      '/configs/base.json': '{ "compilerOptions": { "paths": { "~/*": ["../proj/src/*"] } } }',
      '/proj/src/core.ts': 'export const core = 1;',
    });
    const loader = createModuleLoader(vfs, { autoDiscoverTsconfigPaths: true });
    expect(loader.resolver.resolve('~/core', { fromFile: '/proj/src/app.ts', esm: true }).id).toBe(
      '/proj/src/core.ts',
    );
  });

  it('keeps tsconfig discovery off by default', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["src/*"] } } }',
      '/proj/src/foo.ts': 'export const foo = 1;',
    });
    const loader = createModuleLoader(vfs);
    expect(() => loader.resolver.resolve('@/foo', { fromFile: '/proj/app.ts', esm: true })).toThrow(
      /Cannot find module '@\/foo'/,
    );
  });

  it('explicit paths override auto-discovered paths', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["src/*"] } } }',
      '/proj/src/foo.ts': 'export const wrong = 1;',
      '/proj/manual/foo.ts': 'export const right = 1;',
    });
    const loader = createModuleLoader(vfs, {
      autoDiscoverTsconfigPaths: true,
      paths: { '@/*': '/proj/manual/*' },
    });
    expect(loader.resolver.resolve('@/foo', { fromFile: '/proj/app.ts', esm: true }).id).toBe(
      '/proj/manual/foo.ts',
    );
  });

  it('loader invalidation refreshes discovered tsconfig aliases', () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/proj/tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["src/*"] } } }',
      '/proj/src/foo.ts': 'export const before = 1;',
      '/proj/alt/foo.ts': 'export const after = 1;',
    });
    const loader = createModuleLoader(vfs, { autoDiscoverTsconfigPaths: true });
    expect(loader.resolver.resolve('@/foo', { fromFile: '/proj/app.ts', esm: true }).id).toBe(
      '/proj/src/foo.ts',
    );
    vfs.writeFileSync(
      '/proj/tsconfig.json',
      new TextEncoder().encode('{ "compilerOptions": { "paths": { "@/*": ["alt/*"] } } }'),
    );
    loader.invalidate();
    expect(loader.resolver.resolve('@/foo', { fromFile: '/proj/app.ts', esm: true }).id).toBe(
      '/proj/alt/foo.ts',
    );
  });
});

// Node resolution order: LOAD_AS_FILE before LOAD_AS_DIRECTORY. A file-with-
// extension sibling wins over a same-named directory. Verified against Node 24
// (`require('./foo')` with both `foo.js` and `foo/index.js` resolves `foo.js`).
// opencode's ESM `./migration` (sibling `migration.ts` barrel + `migration/`
// SQL-files dir with no index) is the motivating ADR-0053 import-profile case.
describe('file-before-directory precedence (Node parity)', () => {
  function resolveId(
    files: Record<string, string>,
    specifier: string,
    fromFile: string,
    esm = false,
  ): string {
    const vfs = new MemoryFsSync();
    vfs.loadFixture(files);
    return createModuleLoader(vfs).resolver.resolve(specifier, { fromFile, esm }).id;
  }

  it('`./foo` with both `foo.js` and `foo/index.js` resolves the file', () => {
    const id = resolveId(
      {
        '/app/foo.js': "module.exports = 'file';",
        '/app/foo/index.js': "module.exports = 'dir';",
      },
      './foo',
      '/app/main.js',
    );
    expect(id).toBe('/app/foo.js');
  });

  it('ESM `./migration` resolves the `.ts` barrel over a same-named no-index dir', () => {
    const id = resolveId(
      {
        '/pkg/migration.ts': 'export const DatabaseMigration = {};',
        '/pkg/migration/0001_init.ts': 'export const up = () => {};',
      },
      './migration',
      '/pkg/database.ts',
      true,
    );
    expect(id).toBe('/pkg/migration.ts');
  });

  it('directory still resolves when there is no sibling file (no regression)', () => {
    const id = resolveId(
      { '/app/dir/index.js': "module.exports = 'idx';" },
      './dir',
      '/app/main.js',
    );
    expect(id).toBe('/app/dir/index.js');
  });

  it('a sibling file wins over a directory `package.json` main', () => {
    const id = resolveId(
      {
        '/app/lib.js': "module.exports = 'file';",
        '/app/lib/package.json': '{"main": "./entry.js"}',
        '/app/lib/entry.js': "module.exports = 'dir-main';",
      },
      './lib',
      '/app/main.js',
    );
    expect(id).toBe('/app/lib.js');
  });
});

// ADR-0382: retain discovery semantics after explicit async preparation.
beforeAll(() => preloadTsconfigPaths());
