/**
 * `module.registerHooks()` where rifty differs from Node by name, and what it costs a program that
 * registers none. What equals Node: parity `modules/register-hooks`.
 */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../builtins/index.ts';
import { type ModuleLoader, createModuleLoader } from './loader.ts';
import { ModuleHookChains } from './module-hooks.ts';

const load = (
  files: Record<string, string>,
  transformSource?: (req: { readonly source: string }) => Promise<string>,
): ModuleLoader => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  return createModuleLoader(vfs, { cwd: '/entry.js', transformSource });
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

describe('named gaps under hooks', () => {
  it('a second URL of a loaded ES module file is refused and says how to load it anew', async () => {
    const loader = load({
      '/m.mjs': 'export const url = import.meta.url;',
      '/main.mjs': `${HOOKS}${PASS}
export const first = (await import('./m.mjs?id=1')).url;
export const again = (await import('./m.mjs?id=1')).url;
export const second = await import('./m.mjs?id=2').catch((e) => [e.name, e.feature, e.message]);`,
    });
    const { first, again, second } = await loader.import('./main.mjs');
    expect([first, again]).toEqual(['file:///m.mjs?id=1', 'file:///m.mjs?id=1']);
    expect((second as string[]).slice(0, 2)).toEqual([
      'NotImplementedError',
      'module-loader.url-instance',
    ]);
    expect((second as string[])[2]).toContain('restart the program (`npm run dev`)');
  });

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

  it('TypeScript text of a load hook is refused; a `.ts` file goes the loader’s own way', async () => {
    const loader = load(
      {
        '/package.json': '{"type":"module"}',
        '/t.ts': 'export const t: number = 1;',
        '/main.mjs': `${HOOKS}
const text = 'export const v: number = 1;';
registerHooks({
  resolve: (s, c, next) => (s === 'virtual:ts' ? { url: s, shortCircuit: true } : next(s, c)),
  load: (u, c, next) =>
    u === 'virtual:ts' ? { format: 'module-typescript', source: text, shortCircuit: true } : next(u, c),
});
export const { t } = await import('./t.ts');
export const given = await import('virtual:ts').catch((e) => e.feature);`,
      },
      async ({ source }) => source.replace(': number', ''),
    );
    const { t, given } = await loader.import('./main.mjs');
    expect([t, given]).toEqual([1, 'module.registerHooks.typescript']);
  });

  it('`require` of TypeScript is the same named gap as without hooks', () => {
    const loader = load({
      '/t.ts': 'const t: number = 1;',
      '/main.cjs': `require('node:module').registerHooks({ resolve: (s, c, next) => next(s, c) });
try { require('./t.ts') } catch (e) { module.exports = e.feature }`,
    });
    expect(loader.require('./main.cjs')).toBe('module-loader.ts-via-require');
  });
});
