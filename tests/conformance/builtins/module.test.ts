import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { registerBuiltin } from '../../../packages/io/src/index.ts';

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
      '/app/main.js': `
        const M = require('node:module');
        const gap = (fn) => { try { fn(); return 'no throw'; } catch (e) { return e.name + ' ' + e.message.split(' (')[0]; } };
        module.exports = {
          absent: ['_debug', '_findPath', 'runMain', 'findPackageJSON', 'stripTypeScriptTypes', 'SourceMap', '_readPackage', '_stat', '_pathCache', 'setSourceMapsSupport'].filter((k) => k in M),
          wrap: [gap(() => { M.wrap = (s) => s; }), gap(() => { M.wrapper = []; }), gap(() => { M.wrapper[0] = ''; }), gap(() => { delete M.wrapper[0]; }), M.wrap('x')],
          isMain: gap(() => M._load('./dep.js', module, true)),
        };
      `,
    });
    const gap = (name: string) => `NotImplementedError Not implemented: module.${name}`;
    expect(loader.require('./main.js', '/app/entry.js')).toEqual({
      absent: [],
      wrap: [
        gap('wrap'),
        gap('wrapper'),
        gap('wrapper'),
        gap('wrapper'),
        '(function (exports, require, module, __filename, __dirname) { x\n});',
      ],
      isMain: gap('_load'),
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

  it('a patched _nodeModulePaths or a replaced prototype.load is a named gap; restored, the module loads', () => {
    const loader = setup({
      '/app/node_modules/pkg/index.js': "module.exports = 'app';",
      '/extra/node_modules/pkg/index.js': "module.exports = 'extra';",
      '/app/lib/a.js': "module.exports = require('pkg');",
      '/app/lib/c.js': "module.exports = 'c';",
      '/app/main.js': `
        const M = require('node:module');
        const gap = (fn) => { try { return fn(); } catch (e) { return e.name + ' ' + e.message.split(' (')[0]; } };
        const original = M._nodeModulePaths;
        // app-module-path / module-alias addPath: an extra directory searched first (Node: 'extra').
        M._nodeModulePaths = function (from) { return ['/extra/node_modules', ...original.call(this, from)]; };
        const paths = gap(() => require('./lib/a.js'));
        M._nodeModulePaths = original;
        const load = M.prototype.load;
        M.prototype.load = function (filename) { return load.call(this, filename); };
        const replaced = gap(() => require('./lib/c.js'));
        M.prototype.load = load;
        module.exports = [paths, replaced, require('./lib/a.js'), require('./lib/c.js'), Object.keys(require.cache).length];
      `,
    });
    expect(loader.require('./main.js', '/app/entry.js')).toEqual([
      'NotImplementedError Not implemented: module._nodeModulePaths',
      'NotImplementedError Not implemented: module.prototype.load',
      'app',
      'c',
      4,
    ]);
  });

  it('require-from-string with paths naming another existing node_modules is the paths gap, never another package', () => {
    const loader = setup({
      '/app/lib/node_modules/pkg/index.js': "module.exports = 'lib';",
      '/other/node_modules/pkg/index.js': "module.exports = 'other';",
      '/app/main.js': `
        const M = require('node:module');
        const file = '/app/lib/input.js';
        // require-from-string's prependPaths (Node: 'other').
        const m = new M(file, module);
        m.filename = file;
        m.paths = ['/other/node_modules', ...M._nodeModulePaths('/app/lib')];
        let message;
        try { m._compile("module.exports = require('pkg')", file); } catch (e) { message = e.message.split(':').slice(0, 2).join(':'); }
        module.exports = message;
      `,
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe(
      'Not implemented: module._resolveFilename.paths (pkg',
    );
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

  it('a replaced Module._cache or _extensions table is a named gap at the next require', () => {
    const loader = setup({
      '/app/dep.js': 'module.exports = 1;',
      '/app/main.js': `
        const M = require('node:module');
        const saved = M._cache;
        M._cache = Object.create(null);
        let message;
        try { require('./dep.js'); } catch (e) { message = e.message.split(' (')[0]; }
        M._cache = saved;
        module.exports = [message, require('./dep.js')];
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
        // pnpm's vendored PnP fake module: paths from the file itself, its own extra entry absent.
        const fake = new M(file, null);
        fake.filename = file;
        fake.paths = M._nodeModulePaths(file);
        const other = new M(file, null);
        other.filename = file;
        other.paths = ['/other/node_modules', ...M._nodeModulePaths('/app/lib')];
        let message;
        try { other.require('pkg'); } catch (e) { message = e.message.split(':')[0] + ':' + e.message.split(':')[1]; }
        module.exports = [fake.require('pkg'), M._resolveFilename('pkg', fake, false, { plugnplay: false }), message];
      `,
    });
    expect(loader.require('./main.js', '/app/entry.js')).toEqual([
      'app',
      '/app/node_modules/pkg/index.js',
      'Not implemented: module._resolveFilename.paths (pkg',
    ]);
  });

  it("an embedder's own module (rifty:host) is a builtin through Module: module.require, _resolveFilename, a hook", () => {
    const name = 'rifty:conformance-own-module';
    const own = Object.freeze({ own: true });
    registerBuiltin(name, () => own);
    const loader = setup({
      '/app/main.js': `
        const M = require('node:module');
        const rows = [module.require('${name}'), M._resolveFilename('${name}', module), M._load('${name}', module, false)];
        const original = M._resolveFilename;
        M._resolveFilename = function () { return original.apply(this, arguments); };
        rows.push(require('${name}'), require.resolve('${name}'));
        M._resolveFilename = original;
        module.exports = rows;
      `,
    });
    expect(loader.require('./main.js', '/app/entry.js')).toEqual([own, name, own, own, name]);
  });

  it('syncBuiltinESMExports skips builtins requirable only as node:<name>, as Node', async () => {
    // Node 24.16.0: `node:sqlite`'s `DatabaseSync` stays the linked value after a replace + sync.
    // `sea` is scheme-only in Node; rifty ships none, so this registers one.
    const sea = { getAsset: () => 'original' };
    registerBuiltin('sea', () => sea);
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
  });
});
