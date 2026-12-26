import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import '../builtins/index.ts';
import { createModuleLoader } from './loader.ts';
import { createTwinSubstitutionHook } from './twin-substitution.ts';

type Run = (options?: unknown) => Promise<Record<string, unknown>>;

describe('warm import faults', () => {
  it('poisoned-cache: a memoized path can disappear or become a link', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/driver.cjs': "module.exports = () => import('./dep.cjs');",
      '/dep.cjs': 'exports.x = 1;',
      '/other.cjs': 'exports.x = 2;',
    });
    const loader = createModuleLoader(fs);
    const run = loader.require('/driver.cjs') as Run;
    expect((await run()).x).toBe(1);
    fs.rmSync('/dep.cjs', {});
    await expect(run()).rejects.toMatchObject({ code: 'ENOENT' });
    fs.symlinkSync('/other.cjs', '/dep.cjs');
    expect(await run()).toBe(await loader.import('/other.cjs'));
    expect((await run()).x).toBe(2);
  });

  it('poisoned-cache: the imported namespace survives new ESM syntax until invalidation', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({ '/dep.js': 'exports.x = 42;' });
    const loader = createModuleLoader(fs);
    const first = await loader.import('/dep.js');
    fs.loadFixture({ '/dep.js': 'export const x = 0;' });
    expect(await loader.import('/dep.js')).toBe(first);
    expect(first.x).toBe(42);
    loader.invalidate('/dep.js');
    expect((await loader.import('/dep.js')).x).toBe(0);
  });

  it('concurrent-same-key: two pending imports keep their run across invalidation', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/dep.cjs': "exports.a = import('./dep.cjs'); exports.b = import('./dep.cjs');",
    });
    const loader = createModuleLoader(fs);
    const old = loader.require('/dep.cjs') as { a: Promise<unknown>; b: Promise<unknown> };
    loader.invalidate('/dep.cjs');
    fs.loadFixture({ '/dep.cjs': 'exports.x = 2;' });
    const fresh = loader.import('/dep.cjs');
    expect(await old.a).toBe(await old.b);
    expect(await old.b).toMatchObject({ default: old });
    expect((await fresh).x).toBe(2);
  });

  it('poisoned-cache: the same error survives a rewrite until invalidation', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/driver.cjs': "module.exports = () => import('./dep.js');",
      '/dep.js': "throw new Error('first');",
    });
    const loader = createModuleLoader(fs);
    const run = loader.require('/driver.cjs') as Run;
    const error = await run().catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(Error);
    fs.loadFixture({ '/dep.js': 'exports.x = 2;' });
    await expect(run()).rejects.toBe(error);
    loader.invalidate();
    expect((await run()).x).toBe(2);
  });

  it('observable-order: reads attributes and runs newly registered hooks before reuse', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/driver.cjs': `
        exports.run = opts => import('./dep.cjs', opts);
        exports.install = () => require('node:module').registerHooks({
          resolve(s, ctx, next) {
            if (s === './dep.cjs') throw new Error(ctx.importAttributes.mode || 'hook');
            return next(s, ctx);
          }
        });
      `,
      '/dep.cjs': 'exports.x = 1;',
    });
    const { run, install } = createModuleLoader(fs).require('/driver.cjs') as {
      run: Run;
      install: () => void;
    };
    expect((await run()).x).toBe(1);
    await expect(run({ with: { mode: 1 } })).rejects.toThrow(TypeError);
    install();
    await expect(run()).rejects.toThrow('hook');
    await expect(run({ with: { mode: 'custom' } })).rejects.toThrow('custom');
  });

  it('poisoned-cache: a twin can start redirecting a previously imported file', async () => {
    const fs = new MemoryFsSync();
    fs.loadFixture({
      '/app/package.json': '{"name":"app","version":"1.0.0"}',
      '/app/native.js': 'exports.x = 1;',
      '/twin/package.json': '{"name":"twin","version":"1.0.0"}',
      '/twin/entry.js': 'exports.x = 2;',
    });
    let enabled = false;
    const loader = createModuleLoader(fs, {
      twinSubstitution: (view) =>
        createTwinSubstitutionHook(view, {
          matches: () => enabled,
          catalogue: [
            {
              packageName: 'app',
              admittedRange: '^1',
              redirects: { 'native.js': 'entry.js' },
              twin: { packageName: 'twin', version: 'same-as-trigger' },
            },
          ],
          ensureTwin: () => '/twin',
        }),
    });
    expect((await loader.import('/app/native.js')).x).toBe(1);
    enabled = true;
    expect((await loader.import('/app/native.js')).x).toBe(2);
  });
});
