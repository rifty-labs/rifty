import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import '../builtins/index.ts';
import { createModuleLoader } from './loader.ts';
import { createResolver, isRelativeSpecifier } from './resolver.ts';

function countingFs(): { fs: MemoryFsSync; stats: Map<string, number> } {
  const fs = new MemoryFsSync();
  const stats = new Map<string, number>();
  const origStat = fs.statSyncOrNull.bind(fs);
  fs.statSyncOrNull = ((path: string) => {
    stats.set(path, (stats.get(path) ?? 0) + 1);
    return origStat(path);
  }) as typeof fs.statSyncOrNull;
  return { fs, stats };
}

function runLiveNode(files: Record<string, string>, entry: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rifty-esm-opt9-')));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const target = join(root, rel.replace(/^\//, ''));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    const result = spawnSync(process.execPath, [entry.replace(/^\//, '')], {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(result.status, result.stderr).toBe(0);
    return result.stdout.trim();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('ESM resolver dirOf, scope caching, and bare-specifier optimizations', () => {
  it('does not call vfs.statSyncOrNull(fromFile) on static imports or resolveCache hits from loaded ES modules', async () => {
    const { fs, stats } = countingFs();
    fs.loadFixture({
      '/app/package.json': JSON.stringify({ name: 'app', type: 'module' }),
      '/app/node_modules/dep/package.json': JSON.stringify({
        name: 'dep',
        type: 'module',
        exports: { '.': './index.js' },
      }),
      '/app/node_modules/dep/index.js': 'export const d = 10;\n',
      '/app/d1.mjs': 'export const a = 1;\n',
      '/app/d2.mjs': 'export const b = 2;\n',
      '/app/d3.mjs': 'export const c = 3;\n',
      '/app/importer.mjs': [
        "import { a } from './d1.mjs';",
        "import { b } from './d2.mjs';",
        "import { c } from './d3.mjs';",
        "import { a as aq } from './d1.mjs?q=1';",
        "import { d } from 'dep';",
        'export const sum = a + b + c + aq + d;',
      ].join('\n'),
    });
    const loader = createModuleLoader(fs, { cwd: '/app' });
    const ns = await loader.import('./importer.mjs', '/app/__entry.mjs');
    expect(ns.sum).toBe(17);

    // `/app/importer.mjs` was stat'd only once when resolved as a target by __entry.mjs,
    // never again when acting as `fromFile` for its 5 static imports (including `?q=1`).
    expect(stats.get('/app/importer.mjs')).toBe(1);

    // Subsequent byModule resolvePath calls (resolveCache hits + marked URLs) from the loaded
    // module perform zero VFS stats on `fromFile` (and zero VFS stats at all on cache hits).
    stats.clear();
    for (let i = 0; i < 5; i++) {
      loader.resolver.resolvePath('./d1.mjs', {
        fromFile: '/app/importer.mjs',
        esm: true,
        byModule: true,
      });
      loader.resolver.resolvePath('./d2.mjs', {
        fromFile: '/app/importer.mjs',
        esm: true,
        byModule: true,
      });
      loader.resolver.resolvePath('dep', {
        fromFile: '/app/importer.mjs',
        esm: true,
        byModule: true,
      });
    }
    expect(stats.size).toBe(0);

    // Even a marked URL (`byUrl = true`, bypassing resolveCache) does not stat `fromFile`.
    loader.resolver.resolvePath('./d1.mjs?q=2', {
      fromFile: '/app/importer.mjs',
      esm: true,
      byModule: true,
    });
    expect(stats.get('/app/importer.mjs')).toBeUndefined();
  });

  it('re-stats fromFile when a previously required file is replaced by a directory and resolved externally or via hooks', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/workspace/t': 'module.exports = 1;\n',
      '/workspace/x.mjs': "export default 'outer';\n",
    });
    const loader = createModuleLoader(fs, { cwd: '/workspace' });
    expect(loader.require('./t', '/workspace/run.cjs')).toBe(1);

    // Replace the previously loaded file `/workspace/t` with a directory of the same path.
    fs.rmSync('/workspace/t', { recursive: false });
    fs.loadFixture({ '/workspace/t/x.mjs': "export default 'inner';\n" });

    // External caller (no `byModule`) must see `/workspace/t` is now a directory.
    expect((await loader.import('./x.mjs', '/workspace/t')).default).toBe('inner');

    // Hooked resolution with `parentURL` pointing at `/workspace/t/` (file-to-directory parity).
    fs.loadFixture({
      '/workspace/hook-check.cjs': [
        "const { registerHooks } = require('node:module');",
        "const { pathToFileURL } = require('node:url');",
        "const parentURL = pathToFileURL('/workspace/t/').href;",
        'const h = registerHooks({ resolve: (s, c, next) => next(s, { ...c, parentURL }) });',
        "module.exports = import('./x.mjs').then((m) => m.default).finally(() => h.deregister());",
      ].join('\n'),
    });
    const hooked = loader.require('./hook-check.cjs', '/workspace/run.cjs') as Promise<string>;
    expect(await hooked).toBe('inner');
  });

  it('matches live Node when a loaded ES module file is replaced by a directory before import() or import.meta.resolve()', async () => {
    const files: Record<string, string> = {
      '/x.mjs': "export default 'outer';\n",
      '/t.mjs': [
        "import fs from 'node:fs';",
        "import { fileURLToPath } from 'node:url';",
        'const self = fileURLToPath(import.meta.url);',
        'fs.rmSync(self);',
        'fs.mkdirSync(self);',
        "fs.writeFileSync(self + '/x.mjs', \"export default 'inner';\\n\");",
        "export const dyn = (await import('./x.mjs')).default;",
        "export const dynQuery = (await import('./x.mjs?a')).default;",
        "export const resolved = import.meta.resolve('./x.mjs');",
      ].join('\n'),
      '/driver.mjs': [
        "import * as t from './t.mjs';",
        "import { fileURLToPath } from 'node:url';",
        'console.log(JSON.stringify({',
        '  dyn: t.dyn,',
        '  dynQuery: t.dynQuery,',
        "  resolvedEndsWithOuter: fileURLToPath(t.resolved).endsWith('/x.mjs') && !fileURLToPath(t.resolved).endsWith('/t.mjs/x.mjs'),",
        '}));',
      ].join('\n'),
    };
    const expected = JSON.parse(runLiveNode(files, '/driver.mjs')) as Record<string, unknown>;

    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/x.mjs': "export default 'outer';\n",
      '/t.mjs': [
        "export const dyn = () => import('./x.mjs');",
        "export const dynQuery = () => import('./x.mjs?a');",
        "export const metaResolve = () => import.meta.resolve('./x.mjs');",
      ].join('\n'),
    });
    const loader = createModuleLoader(fs, { cwd: '/' });
    const mod = (await loader.import('./t.mjs', '/__boot.mjs')) as {
      dyn: () => Promise<{ default: string }>;
      dynQuery: () => Promise<{ default: string }>;
      metaResolve: () => string;
    };
    fs.rmSync('/t.mjs', { recursive: false });
    fs.loadFixture({ '/t.mjs/x.mjs': "export default 'inner';\n" });

    const actual = {
      dyn: (await mod.dyn()).default,
      dynQuery: (await mod.dynQuery()).default,
      resolvedEndsWithOuter:
        mod.metaResolve().endsWith('/x.mjs') && !mod.metaResolve().endsWith('/t.mjs/x.mjs'),
    };
    expect(actual).toEqual(expected);
    expect(actual).toEqual({ dyn: 'outer', dynQuery: 'outer', resolvedEndsWithOuter: true });
  });

  it('does not cache package.json scope on .mjs loads before it is deleted (parity with Node)', async () => {
    const files: Record<string, string> = {
      '/package.json': JSON.stringify({ type: 'module' }),
      '/lib.js': "module.exports = 'cjs';\n",
      '/run.mjs': [
        "import fs from 'node:fs';",
        "import { fileURLToPath } from 'node:url';",
        "fs.rmSync(fileURLToPath(new URL('./package.json', import.meta.url)));",
        "console.log((await import('./lib.js')).default);",
      ].join('\n'),
    };
    const expected = runLiveNode(files, '/run.mjs');

    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/package.json': JSON.stringify({ type: 'module' }),
      '/app/lib.js': "module.exports = 'cjs';\n",
      '/app/run.mjs': 'export const ok = 1;\n',
    });
    const loader = createModuleLoader(fs, { cwd: '/app' });
    expect((await loader.import('./run.mjs', '/app/__boot.mjs')).ok).toBe(1);
    fs.rmSync('/app/package.json', { recursive: false });
    expect((await loader.import('./lib.js', '/app/run.mjs')).default).toBe(expected);
  });

  it('matches live Node when a closer package.json is written mid-process after an ESM scope lookup, and clears on forgetProgram()', async () => {
    const files: Record<string, string> = {
      '/outer-esm/package.json': JSON.stringify({ type: 'module' }),
      '/outer-esm/sub/a.js': 'export const a = 1;\n',
      '/outer-esm/sub/b.js': "module.exports = 'cjs';\n",
      '/outer-cjs/package.json': JSON.stringify({}),
      '/outer-cjs/out/a.js': 'module.exports = 1;\n',
      '/outer-cjs/out/b.js': 'module.exports = 2;\n',
      '/driver.mjs': [
        "import fs from 'node:fs';",
        "import { fileURLToPath } from 'node:url';",
        "await import('./outer-esm/sub/a.js');",
        "fs.writeFileSync(fileURLToPath(new URL('./outer-esm/sub/package.json', import.meta.url)), JSON.stringify({ type: 'commonjs' }));",
        'let esmErr = null;',
        "try { await import('./outer-esm/sub/b.js'); } catch (e) { esmErr = e.name; }",
        "await import('./outer-cjs/out/a.js');",
        "fs.writeFileSync(fileURLToPath(new URL('./outer-cjs/out/package.json', import.meta.url)), JSON.stringify({ type: 'module' }));",
        "const cjsVal = (await import('./outer-cjs/out/b.js')).default;",
        'console.log(JSON.stringify({ esmErr, cjsVal }));',
      ].join('\n'),
    };
    const expected = JSON.parse(runLiveNode(files, '/driver.mjs')) as Record<string, unknown>;

    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/outer-esm/package.json': JSON.stringify({ type: 'module' }),
      '/outer-esm/sub/a.js': 'export const a = 1;\n',
      '/outer-esm/sub/b.js': "module.exports = 'cjs';\n",
      '/outer-esm/sub/c.js': "module.exports = 'after-forget';\n",
      '/outer-cjs/package.json': JSON.stringify({}),
      '/outer-cjs/out/a.js': 'module.exports = 1;\n',
      '/outer-cjs/out/b.js': 'module.exports = 2;\n',
    });
    const loader = createModuleLoader(fs, { cwd: '/' });

    await loader.import('./outer-esm/sub/a.js', '/__boot.mjs');
    fs.loadFixture({ '/outer-esm/sub/package.json': JSON.stringify({ type: 'commonjs' }) });
    let esmErr: string | null = null;
    try {
      await loader.import('./outer-esm/sub/b.js', '/__boot.mjs');
    } catch (e) {
      esmErr = (e as Error).name;
    }

    await loader.import('./outer-cjs/out/a.js', '/__boot.mjs');
    fs.loadFixture({ '/outer-cjs/out/package.json': JSON.stringify({ type: 'module' }) });
    const cjsVal = (await loader.import('./outer-cjs/out/b.js', '/__boot.mjs')).default;

    expect({ esmErr, cjsVal }).toEqual(expected);
    expect({ esmErr, cjsVal }).toEqual({ esmErr: 'ReferenceError', cjsVal: 2 });

    // forgetProgram() clears esmScopeCache so the next program sees the new closer package.json.
    loader.resolver.forgetProgram();
    expect((await loader.import('./outer-esm/sub/c.js', '/__boot.mjs')).default).toBe(
      'after-forget',
    );
  });

  it('resolves from an actual directory path when fromFile is a directory, not its parent', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/workspace/target.mjs': "export const where = 'parent';\n",
      '/workspace/dir/target.mjs': "export const where = 'dir';\n",
      '/workspace/target.cjs': "module.exports = 'parent-cjs';\n",
      '/workspace/dir/target.cjs': "module.exports = 'dir-cjs';\n",
      '/workspace/driver.mjs': [
        "import { createRequire } from 'node:module';",
        "const req = createRequire('/workspace/dir');",
        "export const fromCreateRequire = req('./target.cjs');",
      ].join('\n'),
    });
    const loader = createModuleLoader(fs, { cwd: '/workspace' });

    // Custom caller / loader.import / resolver.resolve passing a directory as fromFile.
    expect(
      loader.resolver.resolve('./target.mjs', { fromFile: '/workspace/dir', esm: true }).id,
    ).toBe('/workspace/dir/target.mjs');
    expect(
      loader.resolver.resolve('./target.mjs?v=1', { fromFile: '/workspace/dir', esm: true }).id,
    ).toBe('/workspace/dir/target.mjs');
    expect((await loader.import('./target.mjs', '/workspace/dir')).where).toBe('dir');
    expect(loader.require('./target.cjs', '/workspace/dir')).toBe('dir-cjs');

    // createRequire('/workspace/dir') resolves from /workspace/dir, not /workspace.
    expect((await loader.import('./driver.mjs', '/workspace/__boot.mjs')).fromCreateRequire).toBe(
      'dir-cjs',
    );
  });

  it('caches ESM package scope lookups per fromDir while preserving self-reference, broken manifest retry, and invalidation', async () => {
    const { fs, stats } = countingFs();
    fs.loadFixture({
      '/app/package.json': JSON.stringify({
        name: 'my-self-pkg',
        type: 'module',
        exports: { '.': './src/main.js', './sub': './src/sub.js' },
        imports: { '#util': './src/util.js' },
      }),
      '/app/node_modules/ext-a/package.json': JSON.stringify({
        name: 'ext-a',
        type: 'module',
        exports: { '.': './index.js' },
      }),
      '/app/node_modules/ext-a/index.js': "export const ea = 'A';\n",
      '/app/node_modules/ext-b/package.json': JSON.stringify({
        name: 'ext-b',
        type: 'module',
        exports: { '.': './index.js' },
      }),
      '/app/node_modules/ext-b/index.js': "export const eb = 'B';\n",
      '/app/src/main.js': "export const self = 'main';\n",
      '/app/src/sub.js': "export const sub = 'sub-v1';\n",
      '/app/src/util.js': "export const util = 'u';\n",
      '/app/src/deep/entry.js': [
        "import { self } from 'my-self-pkg';",
        "import { sub } from 'my-self-pkg/sub';",
        "import { util } from '#util';",
        "import { ea } from 'ext-a';",
        "import { eb } from 'ext-b';",
        'export const out = [self, sub, util, ea, eb];',
      ].join('\n'),
    });
    const loader = createModuleLoader(fs, { cwd: '/app' });
    const res = await loader.import('./src/deep/entry.js', '/app/__boot.mjs');
    expect(res.out).toEqual(['main', 'sub-v1', 'u', 'A', 'B']);

    // `/app/src/deep/package.json` was only probed once (not 5+ times for every bare/#import).
    expect(stats.get('/app/src/deep/package.json')).toBe(1);

    // Updating package.json + invalidate() sees the updated exports target.
    fs.loadFixture({
      '/app/src/sub2.js': "export const sub = 'sub-v2';\n",
      '/app/package.json': JSON.stringify({
        name: 'my-self-pkg',
        type: 'module',
        exports: { '.': './src/main.js', './sub': './src/sub2.js' },
        imports: { '#util': './src/util.js' },
      }),
    });
    loader.invalidate();
    const res2 = await loader.import('./src/deep/entry.js', '/app/__boot.mjs');
    expect(res2.out).toEqual(['main', 'sub-v2', 'u', 'A', 'B']);

    // Broken package.json is NOT cached in esmScopeCache: fixing it without invalidate succeeds.
    const fsBroken = new MemoryFsSync();
    fsBroken.loadFixture({
      '/pkg/package.json': '{ broken',
      '/pkg/sub/a.mjs': "export const x = 'ok';\n",
      '/pkg/sub/entry.mjs': "import { x } from 'p'; export default x;\n",
    });
    const brokenLoader = createModuleLoader(fsBroken, { cwd: '/pkg' });
    await expect(brokenLoader.import('./sub/entry.mjs', '/pkg/__boot.mjs')).rejects.toThrow(
      /Invalid package config/,
    );
    fsBroken.loadFixture({
      '/pkg/package.json': JSON.stringify({
        name: 'p',
        type: 'module',
        exports: { '.': './sub/a.mjs' },
      }),
    });
    expect((await brokenLoader.import('./sub/entry.mjs', '/pkg/__boot.mjs')).default).toBe('ok');
  });

  it('preserves isRelativeSpecifier and tsconfig alias handling for dot-prefixed bare specifiers', () => {
    expect(isRelativeSpecifier('.')).toBe(true);
    expect(isRelativeSpecifier('..')).toBe(true);
    expect(isRelativeSpecifier('./a')).toBe(true);
    expect(isRelativeSpecifier('../a')).toBe(true);
    expect(isRelativeSpecifier('.hidden')).toBe(false);
    expect(isRelativeSpecifier('..hidden')).toBe(false);
    expect(isRelativeSpecifier('')).toBe(false);
    expect(isRelativeSpecifier('/abs')).toBe(false);

    // A dot-prefixed non-relative specifier still matches tsconfig path aliases.
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/aliased.mjs': 'export const ok = true;\n',
      '/app/entry.mjs': 'export const e = 1;\n',
    });
    const resolver = createResolver(fs, { paths: { '.config': '/app/aliased.mjs' } });
    expect(resolver.resolve('.config', { fromFile: '/app/entry.mjs', esm: true }).id).toBe(
      '/app/aliased.mjs',
    );
  });
});

describe('rebuildExports 1x per ES module and Node parity', () => {
  it('defines namespace export getters once per ordinary ES module across async import(), sync require(esm), barrels, and TLA', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/leaf.mjs': 'export const a = 1; export let b = 2; export function inc() { b += 1; }\n',
      '/barrel.mjs': "export * from './leaf.mjs'; export const c = 3;\n",
      '/tla.mjs': 'export const v = await Promise.resolve(99);\n',
      '/sync-mod.mjs': 'export const s1 = 10; export const s2 = 20;\n',
      '/cjs-exp.cjs': 'exports.namedFromCjs = 42;\n',
      '/reexport-cjs.mjs': "export * from './cjs-exp.cjs'; export const own = 1;\n",
    });

    const loader = createModuleLoader(fs, { cwd: '/' });
    const origDefine = Object.defineProperty;
    const definesPerTarget = new WeakMap<object, number>();
    Object.defineProperty = (<T>(target: T, prop: PropertyKey, desc: PropertyDescriptor): T => {
      if (
        typeof target === 'object' &&
        target !== null &&
        typeof prop === 'string' &&
        desc.get &&
        desc.enumerable &&
        desc.configurable
      ) {
        definesPerTarget.set(target, (definesPerTarget.get(target) ?? 0) + 1);
      }
      return origDefine.call(Object, target, prop, desc) as T;
    }) as typeof Object.defineProperty;

    try {
      const barrel = await loader.import('./barrel.mjs', '/__entry.mjs');
      expect(Object.keys(barrel)).toEqual(['a', 'b', 'c', 'inc']);
      expect(barrel.a).toBe(1);
      expect(barrel.b).toBe(2);
      (barrel.inc as () => void)();
      expect(barrel.b).toBe(3);

      const tla = await loader.import('./tla.mjs', '/__entry.mjs');
      expect(tla.v).toBe(99);

      const synced = loader.require('./sync-mod.mjs', '/__entry.cjs') as Record<string, unknown>;
      expect(synced.s1).toBe(10);
      expect(synced.s2).toBe(20);

      // Each ordinary ES module defines each namespace getter exactly ONCE (1x, not 4x).
      const leafRec = loader.registry.get('/leaf.mjs');
      const barrelRec = loader.registry.get('/barrel.mjs');
      const tlaRec = loader.registry.get('/tla.mjs');
      const syncRec = loader.registry.get('/sync-mod.mjs');
      expect(definesPerTarget.get(leafRec!.exports)).toBe(3); // a, b, inc
      expect(definesPerTarget.get(barrelRec!.exports)).toBe(4); // a, b, c, inc
      expect(definesPerTarget.get(tlaRec!.exports)).toBe(1); // v
      expect(definesPerTarget.get(syncRec!.exports)).toBe(2); // s1, s2

      // CJS `export *` exposes `module.exports` (via resolveOpaqueStarExports) and named CJS exports.
      const cjsStar = await loader.import('./reexport-cjs.mjs', '/__entry.mjs');
      expect(Object.keys(cjsStar)).toEqual(['module.exports', 'namedFromCjs', 'own']);
      expect(cjsStar.namedFromCjs).toBe(42);
      expect(cjsStar.own).toBe(1);
    } finally {
      Object.defineProperty = origDefine;
    }
  });

  it('matches live Node on cyclic ESM, TDZ, hoisted functions, live bindings, CJS export *, and failed modules', async () => {
    const files: Record<string, string> = {
      // Cyclic ESM: hoisted function, TDZ on let/const/default, and live binding updates.
      '/cyc-a.mjs': [
        "import { bFn, bLive, incB, getALiveBeforeInit, getADefaultBeforeInit } from './cyc-b.mjs';",
        'export function aFn() { return 10; }',
        'export const seenBFn = bFn();',
        'export const tdzLive = getALiveBeforeInit();',
        'export const tdzDefault = getADefaultBeforeInit();',
        'export let aLive = 1;',
        'export function incA() { aLive += 5; }',
        'export default 77;',
        'incB();',
        'export const bAfterInc = bLive;',
      ].join('\n'),
      '/cyc-b.mjs': [
        "import aDef, { aFn, aLive } from './cyc-a.mjs';",
        'export function bFn() { return aFn() + 5; }',
        'export let bLive = 2;',
        'export function incB() { bLive += 3; }',
        'export function getALiveBeforeInit() { try { return aLive; } catch (e) { return e.name; } }',
        'export function getADefaultBeforeInit() { try { return aDef; } catch (e) { return e.name; } }',
        'export const bSawAFn = aFn();',
      ].join('\n'),
      // TLA module (directFactory path, no hoisted functions).
      '/tla.mjs': [
        'const x = await Promise.resolve(30);',
        'export let count = x;',
        'export function bump() { count += 1; }',
      ].join('\n'),
      // CJS `export *` (static + dynamic + conflicting dynamic).
      '/cjs1.cjs': [
        'exports.staticOne = 1;',
        "const d = 'dynOne'; exports[d] = 2;",
        "const c = 'conflict'; exports[c] = 'from1';",
      ].join('\n'),
      '/cjs2.cjs': [
        "const d = 'dynTwo'; exports[d] = 3;",
        "const c = 'conflict'; exports[c] = 'from2';",
      ].join('\n'),
      '/cjs-star.mjs': [
        "export * from './cjs1.cjs';",
        "export * from './cjs2.cjs';",
        'export const own = 9;',
      ].join('\n'),
      // Failed evaluation module (throws after partial initialization).
      '/fail-a.mjs':
        "import { ok } from './fail-b.mjs'; export const x = ok; throw new Error('boom-a');\n",
      '/fail-b.mjs':
        "import { x } from './fail-a.mjs'; export const ok = 4; export const readX = () => x;\n",
      '/driver.cjs': `
(async () => {
  const out = {};
  const a = await import('./cyc-a.mjs');
  const b = await import('./cyc-b.mjs');
  a.incA();
  out.cyclic = {
    keysA: Object.keys(a),
    tagA: Object.prototype.toString.call(a),
    seenBFn: a.seenBFn,
    tdzLive: a.tdzLive,
    tdzDefault: a.tdzDefault,
    aLiveAfterInc: a.aLive,
    aDefault: a.default,
    bAfterInc: a.bAfterInc,
    bSawAFn: b.bSawAFn,
    aLiveNow: b.getALiveBeforeInit(),
    aDefNow: b.getADefaultBeforeInit(),
  };

  const tla = await import('./tla.mjs');
  const beforeBump = tla.count;
  tla.bump();
  out.tla = { keys: Object.keys(tla), beforeBump, afterBump: tla.count };

  const cs = await import('./cjs-star.mjs');
  out.cjsStar = {
    keys: Object.keys(cs),
    staticOne: cs.staticOne,
    dynOne: cs.dynOne,
    dynTwo: cs.dynTwo,
    own: cs.own,
    hasConflict: 'conflict' in cs,
  };

  let failErr = null;
  try { await import('./fail-a.mjs'); } catch (e) { failErr = e.message; }
  let failBErr = null;
  try { await import('./fail-b.mjs'); } catch (e) { failBErr = e.message; }
  out.failed = { failErr, failBErr };

  // Also exercise sync require(esm)
  const syncA = require('./cyc-a.mjs');
  out.syncRequireKeys = Object.keys(syncA);

  console.log(JSON.stringify(out));
})();
`,
    };

    const expected = JSON.parse(runLiveNode(files, '/driver.cjs')) as Record<string, unknown>;

    const fs = new MemoryFsSync();
    fs.loadFixture(files);
    const loader = createModuleLoader(fs, { cwd: '/' });

    const a = (await loader.import('./cyc-a.mjs', '/driver.cjs')) as Record<string, unknown>;
    const b = (await loader.import('./cyc-b.mjs', '/driver.cjs')) as Record<string, unknown>;
    (a.incA as () => void)();
    const tla = (await loader.import('./tla.mjs', '/driver.cjs')) as Record<string, unknown>;
    const beforeBump = tla.count;
    (tla.bump as () => void)();
    const cs = (await loader.import('./cjs-star.mjs', '/driver.cjs')) as Record<string, unknown>;

    let failErr: string | null = null;
    try {
      await loader.import('./fail-a.mjs', '/driver.cjs');
    } catch (e) {
      failErr = (e as Error).message;
    }
    let failBErr: string | null = null;
    try {
      await loader.import('./fail-b.mjs', '/driver.cjs');
    } catch (e) {
      failBErr = (e as Error).message;
    }
    const syncA = loader.require('./cyc-a.mjs', '/driver.cjs') as Record<string, unknown>;

    const actual = {
      cyclic: {
        keysA: Object.keys(a),
        tagA: Object.prototype.toString.call(a),
        seenBFn: a.seenBFn,
        tdzLive: a.tdzLive,
        tdzDefault: a.tdzDefault,
        aLiveAfterInc: a.aLive,
        aDefault: a.default,
        bAfterInc: a.bAfterInc,
        bSawAFn: b.bSawAFn,
        aLiveNow: (b.getALiveBeforeInit as () => unknown)(),
        aDefNow: (b.getADefaultBeforeInit as () => unknown)(),
      },
      tla: { keys: Object.keys(tla), beforeBump, afterBump: tla.count },
      cjsStar: {
        keys: Object.keys(cs),
        staticOne: cs.staticOne,
        dynOne: cs.dynOne,
        dynTwo: cs.dynTwo,
        own: cs.own,
        hasConflict: 'conflict' in cs,
      },
      failed: { failErr, failBErr },
      syncRequireKeys: Object.keys(syncA),
    };

    expect(actual).toEqual(expected);
  });
});
