import { MemoryFsSync, VfsError } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import type { CjsRequire } from './cjs.ts';
import { createModuleLoader, createTwinSubstitutionHook } from './index.ts';

describe('require.resolve filename cache faults', () => {
  it.each(['targeted', 'full'])(
    'forgets a symlink on %s invalidation, never caches a read denial',
    (kind) => {
      const fs = new MemoryFsSync();
      fs.loadFixture({
        '/app/run.cjs': 'module.exports = require;',
        '/app/a.js': 'module.exports = 1;',
        '/app/b.js': 'module.exports = 2;',
      });
      fs.symlinkSync('a.js', '/app/link.js');
      const loader = createModuleLoader(fs, { cwd: '/app' });
      const req = loader.require('./run.cjs') as CjsRequire;
      const read = fs.readFileBytesSync.bind(fs);
      let denied = true;
      fs.readFileBytesSync = (path) => {
        if (denied && path === '/app/a.js') throw new VfsError('EACCES', path);
        return read(path);
      };
      for (let i = 0; i < 2; i++) {
        expect(() => req.resolve('./link')).toThrow(expect.objectContaining({ code: 'EACCES' }));
      }
      denied = false;
      expect(req.resolve('./link')).toBe('/app/a.js');
      fs.rmSync('/app/link.js', { recursive: false });
      fs.symlinkSync('b.js', '/app/link.js');
      expect(req.resolve('./link')).toBe('/app/a.js');
      if (kind === 'targeted') loader.invalidate('/app/link.js');
      else loader.invalidate();
      expect(req.resolve('./link')).toBe('/app/b.js');
      expect(req('./link')).toBe(2);
    },
  );

  it('rechecks a byte-dependent twin after a miss, a redirect and a missing entry', () => {
    const fs = new MemoryFsSync();
    const native = '/app/node_modules/native/index.js';
    const entry = '/twin/index.js';
    const installed = 'module.exports = 1;';
    fs.loadFixture({
      '/app/run.cjs': 'module.exports = require.resolve;',
      '/app/node_modules/native/package.json': '{"name":"native","version":"1.0.0"}',
      [native]: installed,
      '/twin/package.json': '{"name":"twin","version":"1.0.0"}',
      [entry]: 'module.exports = 2;',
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
    const resolve = loader.require('./run.cjs') as CjsRequire['resolve'];
    expect(resolve('native')).toBe(native);
    fs.loadFixture({ [native]: 'module.exports = 3;' });
    expect(resolve('native')).toBe(entry);
    fs.rmSync(entry, { recursive: false });
    expect(() => resolve('native')).toThrow(/entry-drift/);
    fs.loadFixture({ [native]: installed });
    expect(resolve('native')).toBe(native);
  });
});
