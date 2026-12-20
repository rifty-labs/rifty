import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';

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

  it('members without a rifty source are loud; presence-detected ones stay absent', () => {
    const loader = setup({
      '/app/main.js': `
        const M = require('node:module');
        const gap = (fn) => { try { fn(); return 'no throw'; } catch (e) { return e.name + ' ' + e.message.split(' (')[0]; } };
        module.exports = {
          calls: ['_debug', '_findPath', 'runMain', 'findPackageJSON', 'stripTypeScriptTypes'].map((k) => gap(() => M[k]('x'))),
          sourceMap: gap(() => new M.SourceMap({})),
          accessors: ['_readPackage', '_stat'].flatMap((k) => [gap(() => M[k]), gap(() => { M[k] = 1; })]),
          wrap: [gap(() => { M.wrap = (s) => s; }), gap(() => { M.wrapper = []; }), gap(() => { M.wrapper[0] = ''; })],
          isMain: gap(() => M._load('./dep.js', module, true)),
          absent: ['_pathCache' in M, 'setSourceMapsSupport' in M],
        };
      `,
    });
    const gap = (name: string) => `NotImplementedError Not implemented: module.${name}`;
    expect(loader.require('./main.js', '/app/entry.js')).toEqual({
      calls: ['_debug', '_findPath', 'runMain', 'findPackageJSON', 'stripTypeScriptTypes'].map(gap),
      sourceMap: gap('SourceMap'),
      accessors: [gap('_readPackage'), gap('_readPackage'), gap('_stat'), gap('_stat')],
      wrap: [gap('wrap'), gap('wrapper'), gap('wrapper')],
      isMain: gap('_load'),
      absent: [false, false],
    });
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
});
