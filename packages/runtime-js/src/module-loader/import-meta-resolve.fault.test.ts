import { MemoryFsSync, VfsError } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import type { CjsRequire } from './cjs.ts';
import { createModuleLoader, createTwinSubstitutionHook } from './index.ts';

describe('import.meta.resolve', () => {
  it('rechecks reads and links without priming the require filename cache', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/main.mjs': `import asset from 'alias' with { type: 'file' };
        export { asset };
        export const resolve = () => import.meta.resolve('./link.js');`,
      '/app/req.cjs': 'module.exports = require;',
      '/app/a.js': 'module.exports = 1;',
      '/app/b.js': 'module.exports = 2;',
    });
    fs.symlinkSync('a.js', '/app/link.js');
    const loader = createModuleLoader(fs, { cwd: '/app', paths: { alias: '/app/link.js' } });
    const { asset, resolve } = (await loader.import('./main.mjs')) as {
      asset: string;
      resolve: () => string;
    };
    expect(asset).toBe('/app/a.js');
    expect(resolve()).toBe('file:///app/a.js');
    const read = fs.readFileBytesSync.bind(fs);
    fs.readFileBytesSync = (path) => {
      if (path === '/app/a.js') throw new VfsError('EACCES', path);
      return read(path);
    };
    expect(resolve).toThrow(expect.objectContaining({ code: 'EACCES' }));
    fs.rmSync('/app/link.js', {});
    expect(resolve).toThrow(expect.objectContaining({ code: 'ENOENT' }));
    fs.symlinkSync('b.js', '/app/link.js');
    const req = loader.require('./req.cjs') as CjsRequire;
    expect(req.resolve('./link.js')).toBe('/app/b.js');
    expect(resolve()).toBe('file:///app/b.js');
  });

  it.each(['targeted', 'full'])('refreshes exports on %s invalidation', async (kind) => {
    const fs = new MemoryFsSync();
    const manifest = '/app/node_modules/dep/package.json';
    fs.loadFixture({
      '/app/main.mjs': "export const resolve = () => import.meta.resolve('dep');",
      [manifest]: '{"exports":"./a.js"}',
      '/app/node_modules/dep/a.js': '',
      '/app/node_modules/dep/b.js': '',
    });
    const loader = createModuleLoader(fs, { cwd: '/app' });
    const resolve = (await loader.import('./main.mjs')).resolve as () => string;
    expect(resolve()).toBe('file:///app/node_modules/dep/a.js');
    fs.loadFixture({ [manifest]: '{"exports":"./b.js"}' });
    if (kind === 'targeted') loader.invalidate(manifest);
    else loader.invalidate();
    expect(resolve()).toBe('file:///app/node_modules/dep/b.js');
  });

  it('rechecks byte-dependent redirects before and under a resolve hook', async () => {
    const fs = new MemoryFsSync();
    const native = '/app/node_modules/native/index.js';
    const installed = 'module.exports = 1;';
    fs.loadFixture({
      '/app/main.mjs': `import { registerHooks } from 'node:module';
        export const resolve = (id) => {
          const decode = TextDecoder.prototype.decode;
          TextDecoder.prototype.decode = function (...args) {
            const text = decode.apply(this, args);
            if (text === 'module.exports = 2;') throw new Error('decoded twin source');
            return text;
          };
          try { return import.meta.resolve(id); }
          finally { TextDecoder.prototype.decode = decode; }
        };
        export const hook = () => registerHooks({
          resolve: (s, c, next) => next(s === 'mapped' ? 'native' : s, c)
        });`,
      '/app/node_modules/native/package.json': '{"name":"native","version":"1.0.0"}',
      [native]: installed,
      '/twin/package.json': '{"name":"twin","version":"1.0.0"}',
      '/twin/index.js': 'module.exports = 2;',
    });
    const loader = createModuleLoader(fs, {
      cwd: '/app',
      twinSubstitution: (view) =>
        createTwinSubstitutionHook(view, {
          catalogue: [
            {
              packageName: 'native',
              admittedRange: '^1',
              installedSource: installed,
              redirects: { 'index.js': 'index.js' },
              twin: { packageName: 'twin', version: 'same-as-trigger' },
            },
          ],
          ensureTwin: () => '/twin',
        }),
    });
    const { resolve, hook } = (await loader.import('./main.mjs')) as {
      resolve: (id: string) => string;
      hook: () => void;
    };
    expect(resolve('native')).toBe(`file://${native}`);
    fs.loadFixture({ [native]: 'module.exports = 3;' });
    expect(resolve('native')).toBe('file:///twin/index.js');
    hook();
    expect(resolve('mapped')).toBe('file:///twin/index.js');
    fs.loadFixture({ [native]: installed });
    expect(resolve('mapped')).toBe(`file://${native}`);
  });
});
