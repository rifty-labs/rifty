/**
 * `module.registerHooks()` where rifty differs from Node by name, and what it costs a program that
 * registers none. What equals Node: parity `modules/register-hooks`.
 */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../builtins/index.ts';
import { type ModuleLoader, createModuleLoader } from './loader.ts';
import { ModuleHookChains } from './module-hooks.ts';

const load = (files: Record<string, string>): ModuleLoader => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  return createModuleLoader(vfs, { cwd: '/entry.js' });
};
const HOOKS = "import { registerHooks } from 'node:module';\n";
const PASS = 'registerHooks({ resolve: (s, c, next) => next(s, c) });\n';

afterEach(() => vi.restoreAllMocks());

describe('without hooks', () => {
  it('no module costs a chain call', async () => {
    const files: Record<string, string> = { '/entry.js': '' };
    const MODULES = 200;
    for (let i = 0; i < MODULES; i++) {
      files[`/m${i}.mjs`] =
        i + 1 < MODULES
          ? `import './m${i + 1}.mjs'; import './c${i}.cjs';`
          : `import './c${i}.cjs';`;
      files[`/c${i}.cjs`] = `require('./d${i}.cjs');`;
      files[`/d${i}.cjs`] = '';
    }
    const resolve = vi.spyOn(ModuleHookChains.prototype, 'resolve');
    const step = vi.spyOn(ModuleHookChains.prototype, 'load');
    await load(files).import('./m0.mjs');
    expect([resolve.mock.calls.length, step.mock.calls.length]).toEqual([0, 0]);
  });
});

describe('an ES module is one per URL under hooks', () => {
  it('a `.ts` file too; `invalidate(id)` drops every one', async () => {
    const loader = load({
      '/package.json': '{"type":"module"}',
      '/t.ts': 'export const t: object = {};',
      '/main.mjs': `${HOOKS}${PASS}export const get = (q) => import('./t.ts' + q);`,
    });
    const { get } = (await loader.import('./main.mjs')) as {
      get: (query: string) => Promise<{ readonly t: object }>;
    };
    const [one, two, again] = [await get('?1'), await get('?2'), await get('?1')];
    expect([one === two, one === again]).toEqual([false, true]);
    loader.invalidate('/t.ts');
    expect((await get('?1')).t).not.toBe(one.t);
  });

  it('a missing export names its importer by path, as without hooks', async () => {
    const loader = load({
      '/main.mjs': `${HOOKS}${PASS}export const run = () => import('./z.mjs?q');`,
      '/z.mjs': "import { bad } from './x.mjs'; bad;",
      '/x.mjs': '',
    });
    const { run } = (await loader.import('./main.mjs')) as { run: () => Promise<unknown> };
    await expect(run()).rejects.toThrow('(imported by /z.mjs)');
  });
});

describe('named gaps under hooks', () => {
  it('a second URL of a CommonJS file gives its one instance, as Node; a file out of `require.cache` is refused', async () => {
    const loader = load({
      '/c.cjs': 'module.exports = {};',
      '/main.mjs': `import { createRequire } from 'node:module';\n${HOOKS}${PASS}
const require = createRequire(import.meta.url);
const one = (await import('./c.cjs?1')).default;
export const same = [one === (await import('./c.cjs?2')).default, one === require('./c.cjs')];
delete require.cache[require.resolve('./c.cjs')];
export const gone = await import('./c.cjs?3').catch((e) => e.feature);`,
    });
    const { same, gone } = await loader.import('./main.mjs');
    expect(same).toEqual([true, true]);
    expect(gone).toBe('module-loader.url-instance');
  });
});
