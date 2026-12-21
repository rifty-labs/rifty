import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { registerBuiltin } from '../../../packages/io/src/index.ts';
import { getProcessCwd, setProcessCwd } from '../../../packages/runtime-js/src/builtins/process.ts';

/** io has no unregister: a name without a factory is absent, as an absent group's (`registerBuiltins`). */
const unregister = (name: string): void => registerBuiltin(name, undefined as never);

function setup(files: Record<string, string>): ReturnType<typeof createModuleLoader> {
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  return createModuleLoader(vfs);
}

describe('node:module', () => {
  it('register and registerHooks (Node loader hooks) are named gaps with Node’s function shape', () => {
    const loader = setup({
      '/app/main.js': `
        const mod = require('node:module');
        const rows = [];
        for (const name of ['register', 'registerHooks']) {
          const fn = mod[name];
          let code;
          try { fn('./hooks.mjs'); } catch (e) { code = e.name + ' ' + e.message.split(' (')[0]; }
          rows.push([name, typeof fn, fn.name, fn.length, mod.Module[name] === fn, code]);
        }
        module.exports = rows;
      `,
    });
    expect(loader.require('./main.js', '/app/entry.js')).toEqual([
      [
        'register',
        'function',
        'register',
        1,
        true,
        'NotImplementedError Not implemented: module.register',
      ],
      [
        'registerHooks',
        'function',
        'registerHooks',
        1,
        true,
        'NotImplementedError Not implemented: module.registerHooks',
      ],
    ]);
  });

  it('exposes compile-cache status constants and a non-throwing disabled result', () => {
    const loader = setup({
      '/app/main.js': `
        const mod = require('node:module');
        const result = mod.enableCompileCache();
        module.exports = {
          constants: mod.constants.compileCacheStatus,
          result,
          dir: mod.getCompileCacheDir(),
        };
      `,
    });
    const out = loader.require('./main.js', '/app/entry.js') as {
      constants: Record<string, number>;
      result: { status: number; message?: string; directory?: string };
      dir: unknown;
    };

    expect(out.constants).toMatchObject({ FAILED: 0, ENABLED: 1, ALREADY_ENABLED: 2, DISABLED: 3 });
    expect(out.result).toMatchObject({
      status: out.constants.FAILED,
      message: expect.stringContaining('compile cache'),
    });
    expect(out.result.directory).toBeUndefined();
    expect(out.dir).toBeUndefined();
  });

  it('flushCompileCache is a quiet no-op when compile cache is unavailable', () => {
    const loader = setup({
      '/app/main.js':
        "const mod = require('node:module'); mod.flushCompileCache(); module.exports = 'ok';",
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe('ok');
  });

  it('isBuiltin reflects the runtime-js builtin registry', () => {
    const loader = setup({
      '/app/main.js': `
        const mod = require('node:module');
        module.exports = [
          mod.isBuiltin('node:path'),
          mod.isBuiltin('path'),
          mod.isBuiltin('node:not-a-real-builtin'),
        ];
      `,
    });
    expect(loader.require('./main.js', '/app/entry.js')).toEqual([true, true, false]);
  });

  it('createRequire(import.meta.url) binds an ESM module back to the same VFS loader', async () => {
    const loader = setup({
      '/app/main.mjs': `
        import { createRequire } from 'node:module';
        const require = createRequire(import.meta.url);
        const dep = require('./dep.cjs');
        export const value = dep.value;
        export const resolved = require.resolve('./dep.cjs');
      `,
      '/app/dep.cjs': "module.exports = { value: 'from-cjs' };",
    });

    const ns = await loader.import('./main.mjs', '/app/entry.mjs');

    expect(ns.value).toBe('from-cjs');
    expect(ns.resolved).toBe('/app/dep.cjs');
  });

  it('Node members rifty does not implement are absent; calls it cannot honour on present ones are loud', () => {
    const loader = setup({
      '/app/dep.js': 'module.exports = 1;',
      '/app/main.js': `
        const M = require('node:module');
        const gap = (fn) => { try { fn(); return 'no throw'; } catch (e) { return e.name + ' ' + e.message.split(' (')[0]; } };
        module.exports = {
          absent: ['_debug', '_findPath', 'runMain', 'findPackageJSON', 'stripTypeScriptTypes', 'SourceMap', '_readPackage', '_stat', '_pathCache', 'setSourceMapsSupport', 'getSourceMapsSupport', 'findSourceMap', 'globalPaths', '_initPaths', '_resolveLookupPaths', '_preloadModules'].filter((k) => k in M),
          protoAbsent: ['load', 'isPreloading'].filter((k) => k in M.prototype || k in module),
          wrap: [gap(() => { M.wrap = (s) => s; }), gap(() => { M.wrapper = []; }), gap(() => { M.wrapper[0] = ''; }), gap(() => { delete M.wrapper[0]; }), M.wrap('x')],
          isMain: gap(() => M._load('./dep.js', module, true)),
          format: gap(() => new M('/app/x.mjs', null)._compile('export const v = 1;', '/app/x.mjs', 'module')),
        };
      `,
    });
    const gap = (name: string) => `NotImplementedError Not implemented: module.${name}`;
    expect(loader.require('./main.js', '/app/entry.js')).toEqual({
      absent: [],
      protoAbsent: [],
      wrap: [
        gap('wrap'),
        gap('wrapper'),
        gap('wrapper'),
        gap('wrapper'),
        '(function (exports, require, module, __filename, __dirname) { x\n});',
      ],
      isMain: gap('_load'),
      format: gap('prototype._compile.format'),
    });
  });

  it('the published builtins/module subpath keeps its named exports', async () => {
    const mod = await import('@riftydev/runtime-js/builtins/module');
    const names = [
      'enableCompileCache',
      'flushCompileCache',
      'getCompileCacheDir',
      'register',
      'registerHooks',
    ];
    expect(names.map((name) => typeof (mod as Record<string, unknown>)[name])).toEqual(
      names.map(() => 'function'),
    );
  });

  it('a parent without an id or a filename resolves a relative request from the cwd, as Node', () => {
    const loader = setup({
      '/app/dep.js': "module.exports = 'root';",
      '/app/lib/dep.js': "module.exports = 'lib';",
      '/app/lib/node_modules/pkg/index.js': "module.exports = 'pkg';",
      '/app/main.js': `
        const M = require('node:module');
        const fake = '/app/lib/fake.js';
        module.exports = [
          M._load('./dep', { filename: fake }, false),
          M._load('./dep', { id: fake }, false),
          M._load('./dep', null, false),
          M._resolveFilename('./dep'),
          M._load('./dep', { id: fake, filename: fake }, false),
          // Empty: absent; relative: from the cwd (Node's path.dirname / path.resolve).
          M._resolveFilename('./dep', { id: 'x', filename: '' }),
          M._resolveFilename('./dep', { id: 'x', filename: 'lib/fake.js' }),
          M._resolveFilename('pkg', { id: 'x', filename: 'lib/fake.js', paths: M._nodeModulePaths('lib') }),
        ];
        const original = M._resolveFilename;
        M._resolveFilename = () => 'dep.js';
        module.exports.push(M._load('anything', module, false));
        M._resolveFilename = original;

      `,
    });
    const cwd = getProcessCwd();
    setProcessCwd('/app');
    try {
      expect(loader.require('./main.js', '/app/entry.js')).toEqual([
        'root',
        'root',
        'root',
        '/app/dep.js',
        'lib',
        '/app/dep.js',
        '/app/lib/dep.js',
        '/app/lib/node_modules/pkg/index.js',
        'root',
      ]);
    } finally {
      setProcessCwd(cwd);
    }
  });

  it("module.require of a cached module whose file is gone returns the cache, as Node's", () => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/app/lib/gone.js': "module.exports = 'gone';",
      '/app/main.js': `
        const M = require('node:module');
        const mod = new M('/app/lib/fake.js', null);
        mod.filename = mod.id;
        mod.paths = M._nodeModulePaths('/app/lib');
        module.exports = () => mod.require('./gone');
      `,
    });
    const loader = createModuleLoader(vfs);
    const again = loader.require('./main.js', '/app/entry.js') as () => unknown;
    expect(again()).toBe('gone');
    vfs.rmSync('/app/lib/gone.js', {});
    expect(again()).toBe('gone');
  });

  it('the published builtins/module default is typed as Module with its statics', async () => {
    const { default: M } = await import('@riftydev/runtime-js/builtins/module');
    // A compile-time check too: `pnpm typecheck` reads these members' types.
    const rows: [boolean, boolean, boolean, boolean] = [
      M.isBuiltin('fs'),
      M.builtinModules.includes('fs'),
      typeof M.createRequire === 'function',
      M.Module.createRequire === M.createRequire,
    ];
    expect(rows).toEqual([true, true, true, true]);
  });

  it('a replaced Module._cache or _extensions table is a named gap in an explicit load; a file require never reads it', () => {
    const loader = setup({
      '/app/dep.js': 'module.exports = 1;',
      '/app/main.js': `
        const M = require('node:module');
        const saved = M._cache;
        M._cache = Object.create(null);
        let message;
        try { module.require('./dep.js'); } catch (e) { message = e.message.split(' (')[0]; }
        const fileRequire = require('./dep.js');
        M._cache = saved;
        module.exports = [message, fileRequire];
      `,
    });
    expect(loader.require('./main.js', '/app/entry.js')).toEqual([
      'Not implemented: module._cache',
      1,
    ]);
  });

  it('a parent whose paths search other node_modules than its own chain is a named gap', () => {
    const loader = setup({
      '/app/node_modules/pkg/index.js': "module.exports = 'app';",
      '/other/node_modules/pkg/index.js': "module.exports = 'other';",
      '/app/main.js': `
        const M = require('node:module');
        const file = '/app/lib/input.js';
        const gap = (fn) => { try { return fn(); } catch (e) { return e.message.split(':').slice(0, 2).join(':'); } };
        const make = (paths) => { const m = new M(file, null); m.filename = file; m.paths = paths; return m; };
        // pnpm's vendored PnP fake module: paths from the file itself, its own extra entry absent.
        const fake = make(M._nodeModulePaths(file));
        // Node: 'other' for each (a relative entry is taken from the cwd).
        const other = make(['/other/node_modules', ...M._nodeModulePaths('/app/lib')]);
        const relative = make(['other/node_modules', ...M._nodeModulePaths('/app/lib')]);
        const missing = make(['missing/node_modules', ...M._nodeModulePaths('/app/lib')]);
        module.exports = [
          fake.require('pkg'),
          M._resolveFilename('pkg', fake, false, { plugnplay: false }),
          missing.require('pkg'),
          gap(() => other.require('pkg')),
          gap(() => relative.require('pkg')),
          gap(() => M._resolveFilename('pkg', fake, false, { paths: ['/other'] })),
        ];
      `,
    });
    const cwd = getProcessCwd();
    setProcessCwd('/');
    try {
      expect(loader.require('./main.js', '/app/entry.js')).toEqual([
        'app',
        '/app/node_modules/pkg/index.js',
        'app',
        'Not implemented: module._resolveFilename (pkg',
        'Not implemented: module._resolveFilename (pkg',
        'Not implemented: module._resolveFilename.options (options.paths and options.conditions are not read',
      ]);
    } finally {
      setProcessCwd(cwd);
    }
  });

  it('odd inputs to explicit calls are named gaps (Node readings: backlog node-module-builtin-module-class)', () => {
    const loader = setup({
      '/app/lib/dep.js': "module.exports = 'dep';",
      '/app/node_modules/cond/package.json': '{"exports":{"custom":"./c.js","default":"./d.js"}}',
      '/app/node_modules/cond/c.js': '',
      '/app/node_modules/cond/d.js': '',
      '/app/main.js': `
        const M = require('node:module');
        const gap = (fn) => { try { return fn(); } catch (e) { return e.name + ' ' + e.message.split(' (')[0]; } };
        const url = new URL('file:///app/lib/x.js');
        const rows = [
          gap(() => M._resolveFilename('./dep', { id: 'x', filename: url, paths: [] })),
          gap(() => M._load('./dep', { id: 'x', filename: 42, paths: [] }, false)),
          M._resolveFilename('node:fs', { id: 'x', filename: url }),
        ];
        const original = M._resolveFilename;
        for (const answer of [42, undefined, url, 'node:fs']) {
          M._resolveFilename = () => answer;
          rows.push(gap(() => M._load('anything', module, false)));
        }
        M._resolveFilename = original;
        M._cache.fs = { exports: 'fake', loaded: true };
        rows.push(gap(() => module.require('fs')), module.require('node:fs') === require('fs'));
        delete M._cache.fs;
        rows.push(
          gap(() => M._resolveFilename('cond', module, false, { conditions: new Set(['custom']) })),
          gap(() => M.prototype._compile.call({}, 'module.exports = 1', '/app/x.js')),
        );
        // Node: ERR_INVALID_ARG_TYPE for a module made before Module.prototype was replaced.
        const old = new M('/app/old.js', null);
        const originalProto = M.prototype;
        M.prototype = { ...originalProto };
        rows.push(gap(() => originalProto._compile.call(old, 'return 1', '/app/old.js')));
        M.prototype = originalProto;
        module.exports = rows;
      `,
    });
    const gap = (name: string) => `NotImplementedError Not implemented: module.${name}`;
    const resolve = gap('_resolveFilename');
    expect(loader.require('./main.js', '/app/entry.js')).toEqual([
      resolve,
      resolve,
      'node:fs',
      resolve,
      resolve,
      resolve,
      resolve,
      gap('_cache'),
      true,
      gap('_resolveFilename.options'),
      gap('prototype._compile'),
      gap('prototype._compile'),
    ]);
  });

  it("a parent's filename behind a getter is a named gap", () => {
    // Node 24.16.0 reads it a path-dependent number of times: '/app/lib/x.js' then '/app/other/x.js' →
    // other/dep.js; then 42 → ERR_INVALID_ARG_TYPE; '#dep' with x, x, '' → MODULE_NOT_FOUND.
    const loader = setup({
      '/app/dep.js': "module.exports = 'root';",
      '/app/lib/dep.js': "module.exports = 'lib';",
      '/app/other/dep.js': "module.exports = 'other';",
      '/app/package.json': '{"imports":{"#dep":"./lib/dep.js"}}',
      '/app/main.js': `
        const M = require('node:module');
        const changing = (...answers) => ({ id: 'x', paths: [], get filename() { return answers.length > 1 ? answers.shift() : answers[0]; } });
        const gap = (fn) => { try { return fn(); } catch (e) { return e.name + ' ' + e.message.split(' (')[0]; } };
        module.exports = [
          gap(() => M._resolveFilename('./dep', changing('/app/lib/x.js', '/app/other/x.js'))),
          gap(() => M._resolveFilename('./dep', changing('/app/lib/x.js', 42))),
          gap(() => M._resolveFilename('#dep', changing('/app/lib/x.js', '/app/lib/x.js', ''))),
        ];
        // An inherited getter under a polluted Object.prototype.value (Node: other/dep.js).
        Object.prototype.value = '/app/lib/x.js';
        const inherited = Object.create({ get filename() { return '/app/other/x.js'; } });
        inherited.id = 'x';
        module.exports.push(gap(() => M._resolveFilename('./dep', inherited)));
        delete Object.prototype.value;
      `,
    });
    const cwd = getProcessCwd();
    setProcessCwd('/app');
    try {
      const gap = 'NotImplementedError Not implemented: module._resolveFilename';
      expect(loader.require('./main.js', '/app/entry.js')).toEqual([gap, gap, gap, gap]);
    } finally {
      setProcessCwd(cwd);
    }
  });

  it("freezing one loader generation's builtinModules leaves the next generation's live", () => {
    const read = `const M = require('node:module'); module.exports = M.builtinModules;`;
    const first = setup({ '/app/main.js': read }).require('./main.js', '/app/entry.js');
    Object.freeze(first);
    registerBuiltin('conformance-late', () => ({}));
    try {
      const next = setup({ '/app/main.js': read }).require(
        './main.js',
        '/app/entry.js',
      ) as string[];
      expect([next.includes('conformance-late'), Object.isFrozen(next)]).toEqual([true, false]);
    } finally {
      unregister('conformance-late');
    }
  });

  it('Object.prototype.value left set does not break a new loader generation', () => {
    // no-coi-process-state "descriptor fields inherited at exit": the next run's loader is built after it.
    const shared = Object.prototype as Record<string, unknown>;
    shared.value = 1;
    let out: unknown;
    try {
      out = setup({
        '/app/main.js':
          "const M = require('node:module'); module.exports = [typeof new M('x').parent, M.wrap('')];",
      }).require('./main.js', '/app/entry.js');
    } catch (error) {
      out = String(error);
    } finally {
      Reflect.deleteProperty(shared, 'value');
    }
    expect(out).toEqual([
      'undefined',
      '(function (exports, require, module, __filename, __dirname) { \n});',
    ]);
  });

  it('the ambient Module (no loader) has no _cache or _extensions, as main', async () => {
    const { default: M } = await import('@riftydev/runtime-js/builtins/module');
    expect(['_cache' in M, '_extensions' in M]).toEqual([false, false]);
  });

  it("an embedder's own module (rifty:host) is a builtin through Module: module.require, _resolveFilename, _load", () => {
    const name = 'rifty:conformance-own-module';
    const own = Object.freeze({ own: true });
    registerBuiltin(name, () => own);
    try {
      const loader = setup({
        '/app/main.js': `
          const M = require('node:module');
          module.exports = [module.require('${name}'), M._resolveFilename('${name}', module), M._load('${name}', module, false)];
        `,
      });
      expect(loader.require('./main.js', '/app/entry.js')).toEqual([own, name, own]);
    } finally {
      unregister(name);
    }
  });

  it('syncBuiltinESMExports skips builtins requirable only as node:<name>, as Node', async () => {
    // Node 24.16.0: `node:sqlite`'s `DatabaseSync` stays the linked value after a replace + sync.
    // `sea` is scheme-only in Node; rifty ships none, so this registers one.
    const sea = { getAsset: () => 'original' };
    registerBuiltin('sea', () => sea);
    try {
      const vfs = new MemoryFsSync();
      vfs.loadFixture({
        '/app/main.mjs': `
        import sea, { getAsset } from 'node:sea';
        import fs, { readFileSync } from 'node:fs';
        import { syncBuiltinESMExports } from 'node:module';
        const [seaOriginal, fsOriginal] = [sea.getAsset, fs.readFileSync];
        sea.getAsset = () => 'replaced';
        fs.readFileSync = () => 'replaced';
        syncBuiltinESMExports();
        export const rows = [getAsset === seaOriginal, readFileSync === fsOriginal];
        sea.getAsset = seaOriginal;
        fs.readFileSync = fsOriginal;
        syncBuiltinESMExports();
      `,
      });
      const ns = (await createModuleLoader(vfs).import('/app/main.mjs', '/app/entry.js')) as {
        rows: boolean[];
      };
      expect(ns.rows).toEqual([true, false]);
    } finally {
      unregister('sea');
    }
  });
});
