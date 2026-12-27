/**
 * Resolver-internal cache correctness (perf items #5 + #15).
 *
 * These caches are the HIGHEST-risk perf change: a stale entry silently breaks
 * guest writes / npm install (which do NOT fire `invalidate`). Each test below
 * locks one non-negotiable invalidation rule; the cache-hit-count tests prove
 * the cache exists at all, and the freshness/never-cache-miss tests prove it
 * never poisons resolution.
 *
 * #5 (Q-2026-06-06-320): package.json parse cache keyed by absolute path,
 *   FULLY cleared in `loader.invalidate()` (both arms).
 * #15 (Q-2026-06-06-321): resolution memo keyed `esm\0fromDir\0specifier`,
 *   FULLY cleared on ANY invalidate, NEVER caching not-found or the
 *   ERR_PACKAGE_PATH_NOT_EXPORTED throw.
 */
import type { FsSync } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import type { CjsRequire } from './cjs.ts';
import { ModuleLoadError } from './errors.ts';
import { createModuleLoader } from './loader.ts';
import { createPackageMemory } from './package-lookup.ts';
import { createResolver } from './resolver.ts';
import { createTwinSubstitutionHook } from './twin-substitution.ts';
import '../builtins/index.ts';

/**
 * Wrap a `MemoryFsSync` and count `readFileBytesSync` + `statSyncOrNull` calls
 * per absolute path. `reads` counts byte reads (proxy for parse work — #5);
 * `stats` counts existence probes (proxy for the node_modules walk — #15, the
 * resolution memo's unique signal, since `readResolved` always re-reads source
 * but a memo HIT skips the walk's `statSyncOrNull(candidateDir)`).
 */
function countingFs(): {
  fs: MemoryFsSync;
  reads: Map<string, number>;
  stats: Map<string, number>;
} {
  const fs = new MemoryFsSync();
  const reads = new Map<string, number>();
  const stats = new Map<string, number>();
  const originalRead = fs.readFileBytesSync.bind(fs);
  fs.readFileBytesSync = (path: string): Uint8Array => {
    reads.set(path, (reads.get(path) ?? 0) + 1);
    return originalRead(path);
  };
  const originalStat = fs.statSyncOrNull.bind(fs);
  fs.statSyncOrNull = ((path: string) => {
    stats.set(path, (stats.get(path) ?? 0) + 1);
    return originalStat(path);
  }) as typeof fs.statSyncOrNull;
  return { fs, reads, stats };
}

describe('resolver package.json parse cache (#5, Q-2026-06-06-320)', () => {
  it('keeps a whole package.json the asking files share until any invalidate', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/pkg/package.json': '{}',
      '/pkg/a.cjs': '',
      '/pkg/b.cjs': '',
      '/pkg/c.cjs': '',
    });
    const loader = createModuleLoader(fs, { cwd: '/pkg' });
    const ask = (file: string) => loader.require(file, '/pkg/asking.cjs');
    const refused = expect.objectContaining({ code: 'ERR_INVALID_PACKAGE_CONFIG' });
    ask('./a.cjs');
    fs.loadFixture({ '/pkg/package.json': '{' });
    ask('./b.cjs');
    for (const id of ['/pkg/a.cjs', undefined]) {
      loader.invalidate(id);
      expect(() => ask('./c.cjs')).toThrow(refused);
      fs.loadFixture({ '/pkg/package.json': '{}' });
      ask('./c.cjs');
      fs.loadFixture({ '/pkg/package.json': '{' });
    }
  });

  it('parses a package.json once across N sibling imports from the same package', () => {
    const { fs, reads } = countingFs();
    fs.loadFixture({
      '/pkg/package.json': JSON.stringify({ name: 'p', type: 'commonjs' }),
      '/pkg/a.js': "module.exports = 'a';",
      '/pkg/b.js': "module.exports = 'b';",
      '/pkg/c.js': "module.exports = 'c';",
    });
    const loader = createModuleLoader(fs);

    loader.require('/pkg/a.js', '/pkg/__entry.js');
    loader.require('/pkg/b.js', '/pkg/__entry.js');
    loader.require('/pkg/c.js', '/pkg/__entry.js');

    // Without a cache, findPackageScope re-decodes+parses /pkg/package.json once
    // per sibling (3×). With the cache it is read exactly once.
    expect(reads.get('/pkg/package.json')).toBe(1);
  });

  it('asks the store once for a package.json, there or not, and for nothing Node does not', async () => {
    const backing = new MemoryFsSync();
    backing.loadFixture({
      '/app/entry.js': "module.exports = require('pkg') + require('./lib/one.js');\n",
      '/app/lib/one.js': "module.exports = require('./two') + require('pkg');\n",
      '/app/lib/two.js': "module.exports = '2';\n",
      '/app/node_modules/pkg/package.json': '{"main":"dist/main.js"}',
      '/app/node_modules/pkg/dist/main.js': "module.exports = require('./part.js');\n",
      '/app/node_modules/pkg/dist/part.js': "module.exports = 'pkg';\n",
    });
    const { fs, calls } = countAllFsCalls(backing);
    const loader = createModuleLoader(fs, { cwd: '/app' });
    expect(loader.require('/app/entry.js', '/app/start.js')).toBe('pkg2pkg');

    const files = calls.map((call) => call.slice(call.indexOf('(') + 1, -1));
    const manifests = files.filter((file) => file.endsWith('/package.json'));
    expect(manifests.length).toBe(new Set(manifests).size);
    expect(manifests).toContain('/app/node_modules/pkg/dist/package.json');
    // `/app/lib/node_modules` is not there: the directory is asked for, nothing below it.
    expect(files.filter((file) => file.startsWith('/app/lib/node_modules'))).toStrictEqual([
      '/app/lib/node_modules',
    ]);
    // A file of the program: found, then read; asking for others it is not looked at again.
    expect(calls.filter((call) => call.includes('/pkg/dist/main.js'))).toStrictEqual([
      'statSyncOrNull(/app/node_modules/pkg/dist/main.js)',
      'readFileBytesSync(/app/node_modules/pkg/dist/main.js)',
      'statSyncOrNull(/app/node_modules/pkg/dist/main.js)',
    ]);
  });

  it('keeps that no package.json was there until any invalidate', () => {
    for (const id of ['/pkg/a.js', undefined]) {
      const fs = new MemoryFsSync();
      fs.loadFixture({ '/pkg/a.js': '', '/pkg/b.js': '', '/pkg/c.js': '' });
      const { resolver, invalidate } = createModuleLoader(fs);
      const typeOf = (file: string) => resolver.resolve(file, { fromFile: file, esm: true });
      expect(typeOf('/pkg/a.js').packageType).toBeUndefined();
      fs.loadFixture({ '/pkg/package.json': '{"type":"module"}' });
      expect(typeOf('/pkg/b.js').packageType).toBeUndefined();
      invalidate(id);
      expect(typeOf('/pkg/c.js').packageType).toBe('module');
    }
  });

  it.each([
    ['ENOENT', 'none'],
    ['ENOTDIR', 'none'],
    ['ELOOP', 'none'],
    ['EISDIR', 'none'],
    ['EACCES', 'none'],
    ['ENXIO', 'none'],
    ['EIO', 'EIO'],
  ])("reads another vfs copy's %s of a package.json as %s", (code, seen) => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/pkg/a.js': '' });
    const read = fs.readFileBytesSync.bind(fs);
    fs.readFileBytesSync = (path) => {
      if (path.endsWith('/package.json')) throw Object.assign(new Error(path), { code });
      return read(path);
    };
    const { resolver } = createModuleLoader(fs);
    const answer = (ask: () => unknown) => {
      try {
        return ask() === null ? 'none' : 'some';
      } catch (error) {
        return (error as { code: string }).code;
      }
    };
    expect(answer(() => resolver.scopeOf('/pkg/a.js', 'require'))).toBe(seen);
    // A failed store is no answer for a file whose format needs no package.json either: a twin asks.
    fs.loadFixture({ '/pkg/a.cjs': '', '/pkg/a.json': '1' });
    const loaded = seen === 'none' ? 'some' : seen;
    expect(answer(() => resolver.readResolved('/pkg/a.cjs'))).toBe(loaded);
    expect(answer(() => resolver.readResolved('/pkg/a.json'))).toBe(loaded);
    expect(answer(() => resolver.filenameOf('/pkg/a.js'))).toBe(loaded);
  });

  it('require.resolve reads the package.json of the files it finds once, and keeps none for Node', () => {
    const { fs, reads } = countingFs();
    fs.loadFixture({ '/p/package.json': '{"type":"commonjs"}', '/p/a.js': '', '/p/b.js': '' });
    const { resolver } = createModuleLoader(fs);
    for (const file of ['/p/a.js', '/p/b.js']) expect(resolver.filenameOf(file)).toBe(file);
    expect(reads.get('/p/package.json')).toBe(1);
    fs.loadFixture({ '/p/package.json': '{"type":"module"}' });
    expect(resolver.resolve('/p/a.js', { fromFile: '/p/a.js', esm: false }).packageType).toBe(
      'module',
    );
  });

  it('what rifty alone asks for: no absence is kept, and any invalidate drops the rest', () => {
    const { fs, reads } = countingFs();
    fs.loadFixture({ '/p/a.json': '1', '/p/b.json': '1' });
    const { resolver, invalidate } = createModuleLoader(fs);
    expect(resolver.readResolved('/p/a.json').packageRoot).toBeNull();
    fs.loadFixture({ '/p/package.json': '{}' });
    for (const id of ['/p/a.json', undefined]) {
      expect(resolver.readResolved('/p/b.json').packageRoot).toBe('/p');
      invalidate(id);
    }
    resolver.readResolved('/p/b.json');
    expect(reads.get('/p/package.json')).toBe(1 + 3);
  });

  it('the package a twin looks for above a type marker is not one Node was told is absent', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/x/dist/package.json': '{"type":"module"}', '/x/dist/a.mjs': '' });
    const twinSubstitution = () => ({ matches: () => true, redirect: () => undefined });
    const { resolver } = createModuleLoader(fs, { twinSubstitution });
    resolver.resolve('/x/dist/a.mjs', { fromFile: '/x/q.mjs', esm: true });
    fs.loadFixture({ '/x/package.json': '{"name":"x"}', '/x/b.js': '' });
    expect(resolver.scopeOf('/x/b.js', 'import')?.pkg.name).toBe('x');
  });

  it('require.resolve under hooks, twins on, keeps no absence', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/p/a.js': '',
      '/p/b.js': 'module.exports = typeof module;',
      '/main.cjs': `const hooks = require('node:module').registerHooks({ resolve: (s, c, next) => next(s, c) });
        exports.found = require.resolve('./p/a.js');
        exports.load = () => { try { return require('./p/b.js'); } finally { hooks.deregister(); } };`,
    });
    const twinSubstitution = () => ({ matches: () => false, redirect: () => undefined });
    const main = createModuleLoader(fs, { twinSubstitution }).require('/main.cjs', '/x.js') as {
      found: string;
      load(): unknown;
    };
    expect(main.found).toBe('/p/a.js');
    fs.loadFixture({ '/p/package.json': '{"type":"module"}' });
    expect(() => main.load()).toThrow('module is not defined');
  });

  it('a loaded file that became a directory is one after invalidate()', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/p/a.js': '', '/p/b.js': '' });
    const { resolver, invalidate } = createModuleLoader(fs);
    resolver.resolve('/p/a.js', { fromFile: '/p/a.js', esm: false });
    fs.rmSync('/p/a.js', {});
    fs.loadFixture({ '/p/a.js/b.js': '' });
    const beside = () => resolver.resolvePath('./b.js', { fromFile: '/p/a.js', esm: false });
    expect(beside()).toMatchObject({ path: '/p/b.js' });
    invalidate();
    expect(beside()).toMatchObject({ path: '/p/a.js/b.js' });
  });

  it('forgetPackages() reads each package.json again: created, removed, changed, broken', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/p/a.js': '', '/p/b.js': '', '/p/package.json': '{}', '/p/in/a.js': '' });
    const { resolver } = createModuleLoader(fs);
    const scope = (file: string) => resolver.scopeOf(file, 'require');
    const beside = () => resolver.resolve('./b.js', { fromFile: '/p/a.js', esm: false }).kind;
    expect([scope('/p/in/a.js')?.dir, beside()]).toEqual(['/p', 'cjs']);
    fs.loadFixture({ '/p/in/package.json': '{}', '/p/package.json': '{"type":"module"}' });
    expect([scope('/p/in/a.js')?.dir, beside()]).toEqual(['/p', 'cjs']);
    resolver.forgetPackages();
    expect([scope('/p/in/a.js')?.dir, scope('/p/a.js')?.pkg.type]).toEqual(['/p/in', 'module']);
    fs.rmSync('/p/in/package.json', {});
    fs.loadFixture({ '/p/package.json': '{' });
    resolver.forgetPackages();
    expect(scope('/p/in/a.js')).toMatchObject({ dir: '/p', broken: expect.anything() });
    expect(beside).toThrow('Invalid package config /p/package.json');
  });

  it('what is read ahead does not replace what Node has asked for since', () => {
    const { node, pending } = createPackageMemory();
    const ahead = pending();
    ahead.set('/p/package.json', null);
    ahead.set('/package.json', null);
    node.set('/p/package.json', { main: 'k.js' });
    ahead.keep();
    expect(node.get('/p/package.json')).toEqual({ main: 'k.js' });
    expect(node.get('/package.json')).toBeNull();
  });

  it('edit package.json -> invalidate() -> next read returns the FRESH value (THE gate)', () => {
    const { fs } = countingFs();
    fs.loadFixture({
      // type:commonjs => the sibling .js classifies CJS.
      '/pkg/package.json': JSON.stringify({ name: 'p', type: 'commonjs' }),
      '/pkg/m.js': "if (typeof module !== 'undefined') module.exports = 'cjs-loaded';",
    });
    const loader = createModuleLoader(fs);

    // Warm the package.json cache (CJS classification, require succeeds).
    expect(loader.require('/pkg/m.js', '/pkg/__entry.js')).toBe('cjs-loaded');

    // Flip the package to type:module. Without invalidate the cached parse is
    // stale, so the .js still classifies CJS (cache hit on the OLD value).
    fs.loadFixture({ '/pkg/package.json': JSON.stringify({ name: 'p', type: 'module' }) });
    loader.invalidate('/pkg/m.js');
    // After invalidate the package.json cache must be cleared, so the resolver
    // re-parses and sees type:module => sync require returns the empty ESM
    // namespace. A stale classification would return the CJS string instead.
    const fresh = loader.require('/pkg/m.js', '/pkg/__entry.js');
    expect(typeof fresh).toBe('object');
    expect(Object.keys(fresh as object)).toStrictEqual([]);
  });

  it('full invalidate() (no id) also clears the package.json cache', () => {
    const { fs, reads } = countingFs();
    fs.loadFixture({
      '/pkg/package.json': JSON.stringify({ name: 'p', type: 'commonjs' }),
      '/pkg/m.js': "module.exports = 'v';",
    });
    const loader = createModuleLoader(fs);

    loader.require('/pkg/m.js', '/pkg/__entry.js');
    expect(reads.get('/pkg/package.json')).toBe(1);

    loader.invalidate();
    loader.require('/pkg/m.js', '/pkg/__entry.js');
    // Full clear forces the package.json to be re-parsed (count climbs to 2).
    expect(reads.get('/pkg/package.json')).toBe(2);
  });
});

describe('resolver package scope', () => {
  it.each([
    '/app/node_modules/dep/index.js',
    '/app/node_modules/@scope/dep/index.js',
    '/app/node_modules/outer/node_modules/dep/index.js',
  ])('does not inherit an outer type:module scope across node_modules for %s', (entry) => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/package.json': JSON.stringify({ type: 'module' }),
      [entry]: "module.exports = 'commonjs';",
    });
    const loader = createModuleLoader(fs);

    expect(loader.require(entry, '/app/[eval]')).toBe('commonjs');
  });

  it('still honors a package-owned type:module scope inside node_modules', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/package.json': JSON.stringify({ type: 'commonjs' }),
      '/app/node_modules/dep/package.json': JSON.stringify({ type: 'module' }),
      '/app/node_modules/dep/index.js': 'export default 42;',
    });
    const loader = createModuleLoader(fs);

    expect(loader.resolver.resolve('dep', { fromFile: '/app/[eval]', esm: false }).kind).toBe(
      'esm',
    );
  });
});

describe('resolver resolution cache (#15, Q-2026-06-06-321)', () => {
  // Drive `loader.resolver.resolve(...)` directly: this exercises the resolution
  // memo (`resolveSpecifierToFile`) in isolation from the registry / executed-
  // module cache (`require` would short-circuit on a 'loaded' record and never
  // re-resolve). `statSyncOrNull('/app/node_modules/dep')` fires once per
  // node_modules walk, so a memo HIT (which skips the walk) shows a flat count.
  const DEP_DIR = '/app/node_modules/dep';
  const fixture = {
    '/app/node_modules/dep/package.json': JSON.stringify({ name: 'dep', main: 'index.js' }),
    '/app/node_modules/dep/index.js': "module.exports = 'dep';",
  };

  it('resolves once per (esm,fromDir,specifier); a sibling re-resolve is a memo hit', () => {
    const { fs, stats } = countingFs();
    fs.loadFixture(fixture);
    const loader = createModuleLoader(fs);

    // Two different fromFiles in the SAME dir /app => same memo key, one walk.
    loader.resolver.resolve('dep', { fromFile: '/app/a.js', esm: false });
    loader.resolver.resolve('dep', { fromFile: '/app/b.js', esm: false });

    expect(stats.get(DEP_DIR)).toBe(1);
  });

  it('full invalidate() clears the resolution cache (re-walk after clear)', () => {
    const { fs, stats } = countingFs();
    fs.loadFixture(fixture);
    const loader = createModuleLoader(fs);

    loader.resolver.resolve('dep', { fromFile: '/app/a.js', esm: false });
    expect(stats.get(DEP_DIR)).toBe(1);

    loader.invalidate();
    loader.resolver.resolve('dep', { fromFile: '/app/a.js', esm: false });
    // Full clear drops the memo -> the node_modules walk re-runs.
    expect(stats.get(DEP_DIR)).toBe(2);
  });

  it('targeted invalidate(id) ALSO full-clears the resolution cache (input-keyed)', () => {
    const { fs, stats } = countingFs();
    fs.loadFixture(fixture);
    const loader = createModuleLoader(fs);

    loader.resolver.resolve('dep', { fromFile: '/app/a.js', esm: false });
    expect(stats.get(DEP_DIR)).toBe(1);

    // A targeted invalidate of an UNRELATED id cannot surgically evict a memo
    // keyed by (esm,fromDir,specifier), so it must FULL-clear the resolution
    // cache (distinct from transformCache's per-id delete).
    loader.invalidate('/some/unrelated/id.js');
    loader.resolver.resolve('dep', { fromFile: '/app/a.js', esm: false });
    expect(stats.get(DEP_DIR)).toBe(2);
  });

  it('NEVER caches a not-found: create the file after a miss (no invalidate) -> now resolves', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/app/entry.js': "module.exports = 'entry';" });
    const loader = createModuleLoader(fs);

    // First resolve: ./late.js does not exist yet -> MODULE_NOT_FOUND.
    expect(() =>
      loader.resolver.resolve('./late.js', { fromFile: '/app/entry.js', esm: false }),
    ).toThrow(ModuleLoadError);

    // Guest write / npm install creates the file WITHOUT firing invalidate.
    fs.loadFixture({ '/app/late.js': "module.exports = 'late';" });

    // A cached absence would poison this forever; the miss must NOT be memoized.
    const resolved = loader.resolver.resolve('./late.js', {
      fromFile: '/app/entry.js',
      esm: false,
    });
    expect(resolved.id).toBe('/app/late.js');
  });

  it('CHARACTERIZATION: a memoised positive masks a now-closer node_modules entry until invalidate() (Q-2026-06-06-321 documented stale-id trade-off)', () => {
    // resolver.ts:159-178 documents the provisional stale-id trade-off
    // (Q-2026-06-06-321): SUCCESSFUL resolutions are memoised by
    // (esm,fromDir,specifier) and a HIT skips the node_modules walk entirely.
    // The deliberate consequence: if a CLOSER target appears after the memo is
    // warmed (without firing invalidate), resolution stays STALE-POSITIVE — the
    // walk is skipped, so the old id is returned. invalidate() is the only thing
    // that drops the memo. Pin that here so a future memo-eviction change cannot
    // silently alter it.
    const { fs } = countingFs();
    fs.loadFixture({
      '/app/node_modules/dep/package.json': JSON.stringify({ name: 'dep', main: 'index.js' }),
      '/app/node_modules/dep/index.js': "module.exports = 'far';",
      '/app/sub/a.js': "module.exports = 'a';",
    });
    const loader = createModuleLoader(fs);

    // Warm: `dep` from /app/sub walks up and resolves the FAR copy at /app.
    const first = loader.resolver.resolve('dep', { fromFile: '/app/sub/a.js', esm: false });
    expect(first.id).toBe('/app/node_modules/dep/index.js');

    // A closer copy appears under /app/sub/node_modules (guest write / install,
    // no invalidate). A fresh walk WOULD prefer it; the memo masks it.
    fs.loadFixture({
      '/app/sub/node_modules/dep/package.json': JSON.stringify({ name: 'dep', main: 'index.js' }),
      '/app/sub/node_modules/dep/index.js': "module.exports = 'near';",
    });

    // STALE-POSITIVE: memo hit returns the FAR id, not the now-closer one.
    const stale = loader.resolver.resolve('dep', { fromFile: '/app/sub/a.js', esm: false });
    expect(stale.id).toBe('/app/node_modules/dep/index.js');

    // invalidate() drops the memo -> the re-walk now finds the CLOSER copy.
    loader.invalidate();
    const fresh = loader.resolver.resolve('dep', { fromFile: '/app/sub/a.js', esm: false });
    expect(fresh.id).toBe('/app/sub/node_modules/dep/index.js');
  });

  it('NEVER caches the ERR_PACKAGE_PATH_NOT_EXPORTED throw (re-throws on repeat)', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/node_modules/pkg/package.json': JSON.stringify({
        name: 'pkg',
        exports: { '.': './index.js' },
      }),
      '/app/node_modules/pkg/index.js': "module.exports = 'pkg';",
      '/app/node_modules/pkg/secret.js': "module.exports = 'secret';",
      '/app/entry.js': "module.exports = 'entry';",
    });
    const loader = createModuleLoader(fs);

    // './secret' is not in the exports map -> ERR_PACKAGE_PATH_NOT_EXPORTED, twice
    // (the throw propagates before the memo `set`, so it is structurally
    // un-cacheable — both calls must throw identically).
    expect(() =>
      loader.resolver.resolve('pkg/secret', { fromFile: '/app/entry.js', esm: false }),
    ).toThrow(/not defined by "exports"/);
    expect(() =>
      loader.resolver.resolve('pkg/secret', { fromFile: '/app/entry.js', esm: false }),
    ).toThrow(/not defined by "exports"/);
  });
});

function countAllFsCalls(backing: MemoryFsSync): { fs: FsSync; calls: string[] } {
  const calls: string[] = [];
  const fs = new Proxy(backing, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        calls.push(`${String(prop)}(${String(args[0] ?? '')})`);
        return Reflect.apply(value, target, args);
      };
    },
  });
  return { fs, calls };
}

describe('resolver builtin resolution makes zero VFS calls', () => {
  it.each([
    ['ESM', true],
    ['CJS', false],
  ])('resolving prefixed, bare, and unknown builtins makes zero VFS calls in %s', (_, esm) => {
    const backing = new MemoryFsSync();
    backing.loadFixture({ '/app/entry.mjs': 'export const ok = 1;\n' });
    const { fs, calls } = countAllFsCalls(backing);
    const resolver = createResolver(fs);

    for (const specifier of ['node:path', 'node:fs', 'node:url', 'path', 'fs', 'util']) {
      const resolved = resolver.resolve(specifier, { fromFile: '/app/entry.mjs', esm });
      expect(resolved.kind).toBe('builtin');
      expect(resolved.id).toBe(specifier.startsWith('node:') ? specifier : `node:${specifier}`);
    }
    expect(() =>
      resolver.resolve('node:definitely-not-a-builtin', { fromFile: '/app/entry.mjs', esm }),
    ).toThrow(ModuleLoadError);

    expect(calls).toStrictEqual([]);
  });

  it('loading ESM and CJS modules with builtin imports/requires adds zero VFS calls', async () => {
    const runPair = async (esm: boolean) => {
      const measure = async (source: string) => {
        const backing = new MemoryFsSync();
        const entry = esm ? '/app/entry.mjs' : '/app/entry.cjs';
        backing.loadFixture({ [entry]: source });
        const { fs, calls } = countAllFsCalls(backing);
        const loader = createModuleLoader(fs);
        if (esm) await loader.import(entry, entry);
        else loader.require(entry, entry);
        return calls.length;
      };
      const bare = await measure(esm ? 'export const v = 1;\n' : 'module.exports = 1;\n');
      const withBuiltins = await measure(
        esm
          ? [
              "import path from 'node:path';",
              "import fs from 'node:fs';",
              "import url from 'node:url';",
              "import util from 'util';",
              "import events from 'events';",
              'export const v = [path, fs, url, util, events].length;',
            ].join('\n')
          : [
              "const path = require('node:path');",
              "const fs = require('node:fs');",
              "const url = require('node:url');",
              "const util = require('util');",
              "const events = require('events');",
              'module.exports = [path, fs, url, util, events].length;',
            ].join('\n'),
      );
      return { bare, withBuiltins };
    };

    const esm = await runPair(true);
    expect(esm.withBuiltins).toBe(esm.bare);

    const cjs = await runPair(false);
    expect(cjs.withBuiltins).toBe(cjs.bare);
  });
});

describe('CJS require cache hit skips re-reading bytes and first-load double reads', () => {
  it('reads each CJS .js, .json, and symlinked file once on first load and zero times on cached re-requires', () => {
    const { fs, reads } = countingFs();
    fs.loadFixture({
      '/app/package.json': JSON.stringify({ name: 'app', type: 'commonjs' }),
      '/app/target.js': 'module.exports = { v: 1 };\n',
      '/app/data.json': JSON.stringify({ ok: true }),
      '/app/a.js':
        "const t1 = require('./target.js');\nconst t2 = require('./target.js');\nconst d1 = require('./data.json');\nconst d2 = require('./data.json');\nconst s1 = require('./link.js');\nconst s2 = require('./link.js');\nmodule.exports = { same: t1 === t2 && t1 === s1 && s1 === s2, d: d1 === d2 && d1.ok };\n",
      '/app/b.js':
        "const t = require('./target.js');\nconst d = require('./data.json');\nconst s = require('./link.js');\nmodule.exports = { v: t.v, ok: d.ok, same: t === s };\n",
    });
    fs.symlinkSync('/app/target.js', '/app/link.js');
    const loader = createModuleLoader(fs, { cwd: '/app' });

    expect(loader.require('./a.js', '/app/entry.js')).toEqual({ same: true, d: true });
    expect(loader.require('./b.js', '/app/entry.js')).toEqual({ v: 1, ok: true, same: true });

    // Every file is read exactly once on first load (no defaultJs/Json double-read, no cached re-read).
    // (For `/app/link.js`, first sight reads through the symlink to `/app/target.js`; subsequent hits read 0.)
    expect(reads.get('/app/a.js')).toBe(1);
    expect(reads.get('/app/b.js')).toBe(1);
    expect(reads.get('/app/data.json')).toBe(1);
    expect(reads.get('/app/target.js')).toBe(2); // once via ./target.js, once on first sight of ./link.js
  });

  it('matches Node 24.16.0 for rewrite on disk, deleted file, retargeted symlink, and package.json changes', () => {
    const { fs, reads } = countingFs();
    fs.loadFixture({
      '/app/rewritten.js': 'module.exports = 1;\n',
      '/app/deleted.js': "module.exports = 'alive';\n",
      '/app/targetA.js': "module.exports = 'A';\n",
      '/app/targetB.js': "module.exports = 'B';\n",
      '/app/realA/index.js': "module.exports = 'pkgA';\n",
      '/app/realB/index.js': "module.exports = 'pkgB';\n",
      '/app/node_modules/pkg-main/package.json': JSON.stringify({
        name: 'pkg-main',
        main: 'a.js',
      }),
      '/app/node_modules/pkg-main/a.js': "module.exports = 'mainA';\n",
      '/app/node_modules/pkg-main/b.js': "module.exports = 'mainB';\n",
      '/app/node_modules/pkg-exp/package.json': JSON.stringify({
        name: 'pkg-exp',
        exports: { '.': './a.js' },
      }),
      '/app/node_modules/pkg-exp/a.js': "module.exports = 'expA';\n",
      '/app/node_modules/pkg-exp/b.js': "module.exports = 'expB';\n",
      '/app/driver.js': 'module.exports = { req: require };\n',
      '/app/driver2.js': 'module.exports = { req: require };\n',
    });
    fs.symlinkSync('/app/targetA.js', '/app/link.js');
    fs.symlinkSync('/app/realA', '/app/node_modules/sympkg');

    const loader = createModuleLoader(fs, { cwd: '/app' });
    const { req } = loader.require('/app/driver.js', '/app/entry.js') as {
      req: ((s: string) => unknown) & { cache: Record<string, unknown> };
    };
    const { req: req2 } = loader.require('/app/driver2.js', '/app/entry.js') as {
      req: (s: string) => unknown;
    };

    // 1. Rewrite on disk: cached returns old exports without re-reading; delete require.cache reloads.
    expect(req('./rewritten.js')).toBe(1);
    const readsBeforeRewrite = reads.get('/app/rewritten.js') ?? 0;
    fs.loadFixture({ '/app/rewritten.js': 'module.exports = 2;\n' });
    expect(req('./rewritten.js')).toBe(1);
    expect(reads.get('/app/rewritten.js')).toBe(readsBeforeRewrite);
    Reflect.deleteProperty(req.cache, '/app/rewritten.js');
    expect(req('./rewritten.js')).toBe(2);
    expect(reads.get('/app/rewritten.js')).toBe(readsBeforeRewrite + 1);

    // 2a. Deleted file: cached returns exports from same and sibling caller (Node 24.16.0); delete cache throws ENOENT.
    expect(req('./deleted.js')).toBe('alive');
    fs.rmSync('/app/deleted.js', { recursive: false });
    expect(req('./deleted.js')).toBe('alive');
    expect(req2('./deleted.js')).toBe('alive');
    Reflect.deleteProperty(req.cache, '/app/deleted.js');
    expect(() => req('./deleted.js')).toThrow(/ENOENT/);

    // 2b. Retargeted file symlink and bare package symlink: matches Node 24.16.0 _pathCache.
    expect(req('./link.js')).toBe('A');
    fs.rmSync('/app/link.js', { recursive: false });
    fs.symlinkSync('/app/targetB.js', '/app/link.js');
    expect(req('./link.js')).toBe('A');
    Reflect.deleteProperty(req.cache, '/app/targetA.js');
    expect(req('./link.js')).toBe('A');

    expect(req('sympkg')).toBe('pkgA');
    fs.rmSync('/app/node_modules/sympkg', { recursive: false });
    fs.symlinkSync('/app/realB', '/app/node_modules/sympkg');
    expect(req('sympkg')).toBe('pkgA');
    Reflect.deleteProperty(req.cache, '/app/realA/index.js');
    expect(req('sympkg')).toBe('pkgA');

    // 3. package.json main / exports changed: matches Node 24.16.0 manifest + _pathCache until invalidate().
    expect(req('pkg-main')).toBe('mainA');
    fs.loadFixture({
      '/app/node_modules/pkg-main/package.json': JSON.stringify({
        name: 'pkg-main',
        main: 'b.js',
      }),
    });
    expect(req('pkg-main')).toBe('mainA');
    Reflect.deleteProperty(req.cache, '/app/node_modules/pkg-main/a.js');
    expect(req('pkg-main')).toBe('mainA');

    expect(req('pkg-exp')).toBe('expA');
    fs.loadFixture({
      '/app/node_modules/pkg-exp/package.json': JSON.stringify({
        name: 'pkg-exp',
        exports: { '.': './b.js' },
      }),
    });
    expect(req('pkg-exp')).toBe('expA');
    Reflect.deleteProperty(req.cache, '/app/node_modules/pkg-exp/a.js');
    expect(req('pkg-exp')).toBe('expA');

    // loader.invalidate() drops resolver caches so retargeted symlinks and updated manifests take effect.
    loader.invalidate();
    expect(loader.require('./link.js', '/app/driver.js')).toBe('B');
    expect(loader.require('sympkg', '/app/driver.js')).toBe('pkgB');
    expect(loader.require('pkg-main', '/app/driver.js')).toBe('mainB');
    expect(loader.require('pkg-exp', '/app/driver.js')).toBe('expB');
  });

  it('matches Node 24.16.0 for custom/replaced require.extensions[.js/.json] and custom suffix hooks', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/a.js': "module.exports = 'origA';\n",
      '/app/b.js': "module.exports = 'origB';\n",
      '/app/c.custom': "module.exports = 'origC';\n",
      '/app/d.json': JSON.stringify({ v: 1 }),
      '/app/driver.js': 'module.exports = { req: require };\n',
    });
    const loader = createModuleLoader(fs, { cwd: '/app' });
    const { req } = loader.require('/app/driver.js', '/app/entry.js') as {
      req: ((s: string) => unknown) & {
        cache: Record<string, unknown>;
        extensions: Record<string, (m: unknown, fn: string) => void>;
      };
    };

    const origJs = req.extensions['.js'];
    const origJson = req.extensions['.json'];
    const calls: string[] = [];

    expect(req('./a.js')).toBe('origA');

    req.extensions['.js'] = function (mod, fn) {
      calls.push(`js:${fn}`);
      // Mutate file on disk before delegating to captured default: must NOT read stale pendingResolved.
      if (fn === '/app/b.js') fs.loadFixture({ '/app/b.js': "module.exports = 'mutatedB';\n" });
      origJs?.call(this, mod, fn);
    };
    req.extensions['.json'] = function (mod, fn) {
      calls.push(`json:${fn}`);
      if (fn === '/app/d.json') fs.loadFixture({ '/app/d.json': JSON.stringify({ v: 99 }) });
      origJson?.call(this, mod, fn);
    };
    req.extensions['.custom'] = function (mod, fn) {
      calls.push(`custom:${fn}`);
      fs.loadFixture({ '/app/c.custom': "module.exports = 'mutatedC';\n" });
      origJs?.call(this, mod, fn);
    };

    // Cached a.js does not fire custom .js hook; uncached b.js/d.json/c.custom do and see fresh disk writes.
    expect(req('./a.js')).toBe('origA');
    expect(req('./b.js')).toBe('mutatedB');
    expect(req('./b.js')).toBe('mutatedB');
    expect(req('./d.json')).toEqual({ v: 99 });
    expect(req('./d.json')).toEqual({ v: 99 });
    expect(req('./c.custom')).toBe('mutatedC');
    expect(req('./c.custom')).toBe('mutatedC');

    // Deleting require.cache[a] makes custom .js hook fire again.
    Reflect.deleteProperty(req.cache, '/app/a.js');
    expect(req('./a.js')).toBe('origA');
    expect(calls).toEqual([
      'js:/app/b.js',
      'json:/app/d.json',
      'custom:/app/c.custom',
      'js:/app/a.js',
    ]);

    // Restoring default extensions + deleting cache reads fresh file on disk.
    if (origJs) req.extensions['.js'] = origJs;
    if (origJson) req.extensions['.json'] = origJson;
    Reflect.deleteProperty(req.extensions, '.custom');
    Reflect.deleteProperty(req.cache, '/app/a.js');
    fs.loadFixture({ '/app/a.js': "module.exports = 'restoredA';\n" });
    expect(req('./a.js')).toBe('restoredA');
  });

  it('checks synthetic cache entries by real filename even after targeted invalidation', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/driver.cjs': 'module.exports = require;',
      '/app/target.js': "module.exports = 'real';",
    });
    fs.symlinkSync('target.js', '/app/link.js');
    const loader = createModuleLoader(fs, { cwd: '/app' });
    const req = loader.require('./driver.cjs') as CjsRequire;
    Object.assign(req.cache, { '/app/link.js': { exports: 'alias' } });
    expect(req('./link.js')).toBe('real');
    loader.invalidate('/app/target.js');
    Object.assign(req.cache, { '/app/target.js': { exports: 'synthetic' } });
    expect(loader.require('./link.js')).toBe('synthetic');
  });

  it.each(['.js', '.json', '.foo.bar'])(
    'reads after a guest %s accessor selects the default',
    (suffix) => {
      const fs = new MemoryFsSync();
      const filename = `/app/dep${suffix}`;
      const source = (n: number) => (suffix === '.json' ? String(n) : `module.exports = ${n};`);
      fs.loadFixture({
        '/app/driver.cjs': 'module.exports = require;',
        [filename]: source(1),
      });
      const loader = createModuleLoader(fs, { cwd: '/app' });
      const req = loader.require('./driver.cjs') as CjsRequire;
      const original = req.extensions[suffix === '.json' ? '.json' : '.js'];
      Object.defineProperty(req.extensions, suffix, {
        get() {
          fs.loadFixture({ [filename]: source(2) });
          return original;
        },
      });
      expect(req(filename)).toBe(2);
    },
  );

  it('observes a guest-installed cache prototype and reads a cache getter only once', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/driver.cjs': 'module.exports = require;',
      '/app/dep.js': "module.exports = 'real';",
    });
    const loader = createModuleLoader(fs, { cwd: '/app' });
    const req = loader.require('./driver.cjs') as CjsRequire;
    const id = req.resolve('./dep');
    Object.setPrototypeOf(req.cache, { [id]: { exports: 'inherited' } });
    expect(req('./dep')).toBe('inherited');
    let calls = 0;
    Object.defineProperty(req.cache, id, {
      configurable: true,
      get() {
        calls++;
        return undefined;
      },
      set(value) {
        Object.defineProperty(req.cache, id, { value });
      },
    });
    expect(req('./dep')).toBe('real');
    expect(calls).toBe(1);
  });

  it('reads fresh bytes after a guest setter publishes the cache entry', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/driver.cjs': 'module.exports = require;',
      '/app/dep.js': 'module.exports = 1;',
    });
    const loader = createModuleLoader(fs, { cwd: '/app' });
    const req = loader.require('./driver.cjs') as CjsRequire;
    const id = req.resolve('./dep');
    Object.defineProperty(req.cache, id, {
      configurable: true,
      set(value) {
        fs.loadFixture({ [id]: 'module.exports = 2;' });
        Object.defineProperty(req.cache, id, { value });
      },
    });
    expect(req('./dep')).toBe(2);
  });

  it('links a warm child without guest Map.has or Array.includes/push', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/driver.cjs': 'module.exports = { require, children: module.children };',
      '/app/dep.js': 'module.exports = 42;',
    });
    const loader = createModuleLoader(fs, { cwd: '/app' });
    const parent = loader.require('./driver.cjs') as { require: CjsRequire; children: unknown[] };
    loader.require('./dep.js');
    const { has } = Map.prototype;
    const { includes, push } = Array.prototype;
    const fail = (): never => {
      throw new Error('guest prototype called');
    };
    try {
      Map.prototype.has = fail;
      Array.prototype.includes = fail;
      Array.prototype.push = fail;
      parent.require('./dep.js');
      parent.require('./dep.js');
    } finally {
      Map.prototype.has = has;
      Array.prototype.includes = includes;
      Array.prototype.push = push;
    }
    expect(parent.children).toEqual([parent.require.cache['/app/dep.js']]);
  });

  it('does not execute a CJS dependency deleted by an earlier static import', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/driver.cjs': 'module.exports = require;',
      // Node imports no `.hook` (ERR_UNKNOWN_FILE_EXTENSION): a CommonJS edge runs the hook.
      '/app/main.mjs': "import './remove.cjs'; import './dep.cjs';",
      '/app/remove.cjs': "require('./remove.hook');",
      '/app/remove.hook': '',
      '/app/dep.cjs': 'module.exports = 42;',
    });
    const loader = createModuleLoader(fs, { cwd: '/app' });
    const req = loader.require('./driver.cjs') as CjsRequire;
    req.extensions['.hook'] = () => fs.rmSync('/app/dep.cjs', { recursive: false });
    expect(() => req('./main.mjs')).toThrow(/Cannot find module/);
  });

  it('reuses ordinary modules with twins enabled, but rechecks every matching real path', () => {
    const { fs, reads } = countingFs();
    fs.loadFixture({
      '/app/package.json': '{"name":"app","version":"1.0.0"}',
      '/app/plain.js': 'module.exports = 1;',
      '/app/native.js': 'module.exports = 2;',
      '/twin/package.json': '{"name":"twin","version":"1.0.0"}',
      '/twin/entry.js': 'module.exports = 3;',
    });
    fs.symlinkSync('native.js', '/app/alias.js');
    const redirects: string[] = [];
    const loader = createModuleLoader(fs, {
      cwd: '/app',
      twinSubstitution: (view) =>
        createTwinSubstitutionHook(view, {
          matches: (path, name) => name === 'app' && path.endsWith('/native.js'),
          catalogue: [
            {
              packageName: 'app',
              admittedRange: '^1',
              redirects: { 'native.js': 'entry.js' },
              twin: { packageName: 'twin', version: 'same-as-trigger' },
            },
          ],
          ensureTwin: () => '/twin',
          onRedirect: ({ from }) => redirects.push(from),
        }),
    });
    for (let i = 0; i < 2; i++) {
      expect(loader.require('./plain.js')).toBe(1);
      expect(loader.require('./alias.js')).toBe(3);
    }
    expect(redirects).toEqual(['/app/native.js', '/app/native.js']);
    expect(reads.get('/app/native.js')).toBe(2);
    expect(reads.get('/app/plain.js')).toBe(1);
  });

  it.each(['import', 'require'] as const)(
    'keeps a retargeted symlink independent after %s',
    async (first) => {
      const fs = new MemoryFsSync();
      fs.loadFixture({
        '/app/a.cjs': "module.exports = 'A';",
        '/app/b.cjs': "module.exports = 'B';",
      });
      fs.symlinkSync('a.cjs', '/app/link.cjs');
      const loader = createModuleLoader(fs, { cwd: '/app' });
      const load = async (kind: string) =>
        kind === 'import'
          ? (await loader.import('./link.cjs')).default
          : loader.require('./link.cjs');
      expect(await load(first)).toBe('A');
      fs.rmSync('/app/link.cjs', { recursive: false });
      fs.symlinkSync('b.cjs', '/app/link.cjs');
      expect(await load(first === 'import' ? 'require' : 'import')).toBe('B');
    },
  );

  it('preserves twin redirects during default extension loading and warm requires', () => {
    const fs = new MemoryFsSync();
    for (const name of ['one', 'two', 'three']) {
      const root = `/app/node_modules/${name}`;
      fs.loadFixture({
        [`${root}/package.json`]: JSON.stringify({ name, version: '1.0.0' }),
        [`${root}/index.js`]: `module.exports = '${name}';`,
      });
    }
    const redirects: string[] = [];
    const loader = createModuleLoader(fs, {
      cwd: '/app',
      twinSubstitution: (view) =>
        createTwinSubstitutionHook(view, {
          catalogue: ['one', 'two'].map((packageName) => ({
            packageName,
            admittedRange: '^1',
            redirects: { 'index.js': 'index.js' },
            twin: {
              packageName: packageName === 'one' ? 'two' : 'three',
              version: 'same-as-trigger',
            },
          })),
          ensureTwin: (name) => `/app/node_modules/${name}`,
          onRedirect: ({ packageName }) => redirects.push(packageName),
        }),
    });
    expect(loader.require('one')).toBe('three');
    expect(loader.require('one')).toBe('three');
    expect(redirects).toEqual(['one', 'two', 'one']);
  });

  it('does not inherit source staging from a polluted prototype on imports', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/app/dep.cjs': 'module.exports = 42;' });
    const loader = createModuleLoader(fs, { cwd: '/app' });
    const proto = Object.prototype as Record<string, unknown>;
    proto.stagePendingResolved = () => {
      throw new Error('inherited staging');
    };
    try {
      expect((await loader.import('./dep.cjs')).default).toBe(42);
    } finally {
      Reflect.deleteProperty(proto, 'stagePendingResolved');
    }
  });

  it('ignores polluted Object.prototype entries and replaced Array.prototype methods on cached CJS require', () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/dep.js': "module.exports = 'real';\n",
      '/app/caller.js':
        "const a = require('./dep.js');\nconst b = require('./dep.js');\nmodule.exports = [a, b];\n",
    });
    const loader = createModuleLoader(fs, { cwd: '/app' });
    const proto = Object.prototype as Record<string, unknown>;
    const origIncludes = Array.prototype.includes;
    const origPush = Array.prototype.push;
    proto['/app/dep.js'] = { exports: 'polluted' };
    let first: unknown;
    let cached: unknown;
    try {
      first = loader.require('/app/caller.js', '/app/entry.js');
      // Also test cached re-require with tampered Array.prototype.includes/push.
      Array.prototype.includes = () => {
        throw new Error('tampered Array.prototype.includes');
      };
      Array.prototype.push = () => {
        throw new Error('tampered Array.prototype.push');
      };
      cached = loader.require('/app/dep.js', '/app/caller.js');
    } finally {
      Array.prototype.includes = origIncludes;
      Array.prototype.push = origPush;
      Reflect.deleteProperty(proto, '/app/dep.js');
    }
    expect(first).toEqual(['real', 'real']);
    expect(cached).toBe('real');
  });
});
