/**
 * `module.registerHooks()` where rifty differs from Node by name, and what it costs a program that
 * registers none. What equals Node: parity `modules/register-hooks`.
 */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../builtins/index.ts';
import { type ModuleLoader, createModuleLoader } from './loader.ts';

const load = (files: Record<string, string>): ModuleLoader => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  return createModuleLoader(vfs, { cwd: '/entry.js' });
};
const HOOKS = "import { registerHooks } from 'node:module';\n";
const PASS = 'registerHooks({ resolve: (s, c, next) => next(s, c) });\n';

afterEach(() => vi.unstubAllGlobals());

describe('without hooks', () => {
  it('no module asks for the hooks’ file', async () => {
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
    vi.stubGlobal('__RIFTY_ASSETS_URL', '/nowhere');
    await expect(load(files).import('./m0.mjs')).resolves.toBeDefined();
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

  it('a missing export shows its importer by URL, as without hooks', async () => {
    const loader = load({
      '/main.mjs': `${HOOKS}${PASS}export const run = () => import('./z.mjs?q');`,
      '/z.mjs': "import { bad } from './x.mjs'; bad;",
      '/x.mjs': '',
    });
    const { run } = (await loader.import('./main.mjs')) as { run: () => Promise<unknown> };
    const error = await run().catch((thrown: unknown) => thrown as Error);
    expect((error as Error).stack?.split('\n').slice(0, 4)).toEqual([
      'file:///z.mjs?q:1',
      "import { bad } from './x.mjs'; bad;",
      '         ^^^',
      "SyntaxError: The requested module './x.mjs' does not provide an export named 'bad'",
    ]);
  });
});

/** Each program and what Node v24.16.0 prints for it, `edit` writing the file. */
describe('the text of a re-export read ahead', () => {
  const run = async (setup: string, body: string, leaf = 'exports.old = 1;'): Promise<unknown> => {
    const vfs = new MemoryFsSync();
    vfs.loadFixture({
      '/leaf.cjs': leaf,
      '/maybe.cjs': "if (globalThis.taken) module.exports = require('./leaf.cjs');",
      '/by.cjs': "module.exports = require('./leaf.cjs');",
      '/main.mjs': `import { createRequire } from 'node:module';\n${HOOKS}
const require = createRequire(import.meta.url);
const evict = (...files) => { for (const file of files) delete require.cache[require.resolve(file)]; };
${setup}
${body}`,
    });
    vi.stubGlobal('edit', (text: string) => vfs.loadFixture({ '/leaf.cjs': text }));
    const loader = createModuleLoader(vfs, { cwd: '/entry.js' });
    vi.stubGlobal('invalidate', (id: string) => loader.invalidate(id));
    return (await loader.import('./main.mjs')).result;
  };

  it('is not run again once the file has run and thrown', async () => {
    const result = await run(
      PASS,
      `await import('./maybe.cjs');
await import('./leaf.cjs').catch(() => {});
edit('exports.fresh = 2;');
export const result = require('./leaf.cjs').fresh;`,
      "throw new Error('broken');",
    );
    expect(result).toBe(2);
  });

  it('names the module that ran it, with no `load` hook', async () => {
    const result = await run(
      PASS,
      `await import('./maybe.cjs');
invalidate('/by.cjs');
require('./leaf.cjs');
edit('exports.fresh = 2;');
evict('./maybe.cjs');
globalThis.taken = true;
export const result = Object.keys(await import('./maybe.cjs?2').finally(() => delete globalThis.taken)).sort();`,
    );
    expect(result).toEqual(['default', 'module.exports', 'old']);
  });

  it('is the hook’s that took itself off as it answered', async () => {
    const result = await run(
      `let count = 0;
const hook = registerHooks({
  load(url, context, next) {
    if (!url.endsWith('/leaf.cjs')) return next(url, context);
    if (++count === 2) hook.deregister();
    return { format: 'commonjs', source: 'exports.given = 42;', shortCircuit: true };
  },
});`,
      `await import('./by.cjs');
evict('./by.cjs', './leaf.cjs');
require('./leaf.cjs');
export const result = (await import('./by.cjs?2')).given;`,
    );
    expect(result).toBe(42);
  });
});

describe('named gaps under hooks', () => {
  it('a second URL of a CommonJS file gives its one instance; out of `require.cache` it runs again', async () => {
    const loader = load({
      '/c.cjs': 'module.exports = {};',
      '/main.mjs': `import { createRequire } from 'node:module';\n${HOOKS}${PASS}
const require = createRequire(import.meta.url);
const one = (await import('./c.cjs?1')).default;
export const same = [one === (await import('./c.cjs?2')).default, one === require('./c.cjs')];
delete require.cache[require.resolve('./c.cjs')];
export const anew = one !== (await import('./c.cjs?3')).default;`,
    });
    const { same, anew } = await loader.import('./main.mjs');
    expect(same).toEqual([true, true]);
    expect(anew).toBe(true);
  });
});
