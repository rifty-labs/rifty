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

  it('a patched _nodeModulePaths naming another existing node_modules is a named gap, not ignored', () => {
    const loader = setup({
      '/app/node_modules/pkg/index.js': "module.exports = 'app';",
      '/extra/node_modules/pkg/index.js': "module.exports = 'extra';",
      '/app/lib/a.js': "module.exports = require('pkg');",
      '/app/main.js': `
        const M = require('node:module');
        const original = M._nodeModulePaths;
        // app-module-path / module-alias addPath: an extra directory searched first.
        M._nodeModulePaths = function (from) { return ['/extra/node_modules', ...original.call(this, from)]; };
        let message;
        try { require('./lib/a.js'); } catch (e) { message = e.message.split(':').slice(0, 2).join(':'); }
        M._nodeModulePaths = original;
        module.exports = message;
      `,
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe(
      'Not implemented: module._resolveFilename.paths (pkg',
    );
  });

  it('a wrapped Module.prototype.load keeps the CJS TypeScript gap loud', () => {
    const loader = setup({
      '/app/x.ts': 'const x: number = 1; module.exports = x;',
      '/app/main.js': `
        const M = require('node:module');
        const original = M.prototype.load;
        M.prototype.load = function (filename) { return original.call(this, filename); };
        let name;
        try { require('./x.ts'); } catch (e) { name = e.name + ' ' + e.message.split(' (')[0]; }
        M.prototype.load = original;
        module.exports = name;
      `,
    });
    expect(loader.require('./main.js', '/app/entry.js')).toBe(
      'NotImplementedError Not implemented: module-loader.ts-via-require',
    );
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
});
