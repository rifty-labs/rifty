import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createModuleLoader } from './loader.ts';

/** `index.mjs` with one `export *` a leaf, as the icon packages have it; `use<n>.mjs` take one name of it. */
function barrel(leaves: number, users: number) {
  const files: Record<string, string> = {};
  let index = '';
  for (let n = 0; n < leaves; n += 1) {
    files[`/leaf${n}.mjs`] = `export const leaf${n} = ${n};`;
    index += `export * from './leaf${n}.mjs';\n`;
  }
  files['/index.mjs'] = index;
  for (let n = 0; n < users; n += 1)
    files[`/use${n}.mjs`] = `import { leaf${n} } from './index.mjs'; export default leaf${n};`;
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  return createModuleLoader(vfs);
}

/** Calls of what a link is made of; a count, for a clock depends on the machine. */
async function operations(run: () => Promise<void>): Promise<number> {
  const spies = [
    vi.spyOn(Object, 'defineProperty'),
    vi.spyOn(Map.prototype, 'get'),
    vi.spyOn(Map.prototype, 'set'),
    vi.spyOn(Set.prototype, 'has'),
    vi.spyOn(Set.prototype, 'add'),
  ];
  await run();
  const count = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
  for (const spy of spies) spy.mockRestore();
  return count;
}

afterEach(() => vi.restoreAllMocks());

describe('the work of linking `export *`', () => {
  it('grows with the number of lines, not with its square', async () => {
    const load = (lines: number) =>
      operations(async () => {
        const all = (await barrel(lines, 0).import('./index.mjs', '/entry.mjs')) as object;
        expect(Object.keys(all)).toHaveLength(lines);
      });
    const small = await load(100);
    // Four times the lines: 4 for a sum over them, 16 if each met every other.
    expect((await load(400)) / small).toBeLessThan(6);
  });

  it('defines no getter of a linked module again', async () => {
    const loader = barrel(400, 21);
    const use = async (n: number) => {
      const user = (await loader.import(`./use${n}.mjs`, '/entry.mjs')) as { default: number };
      expect(user.default).toBe(n);
    };
    await use(0);
    const define = vi.spyOn(Object, 'defineProperty');
    for (let n = 1; n <= 20; n += 1) await use(n);
    // A few for each new module; 400 more for each if the barrel were linked again.
    expect(define.mock.calls.length).toBeLessThan(2000);
  });
});
