// ADR-0623: a named import of any name Node v24.16.0 exports from a builtin rifty ships links, and
// reads what the default export's property reads (`undefined` for one rifty lacks). Node side: the
// generated list (`check:node-builtin-exports-drift` holds it to live Node; `process`: one fixed
// launch). Rifty side: every module the full composition registers (runtime-js's groups, net, sqlite).
import { listBuiltins, nodeBuiltinExports, registerBuiltins } from '@riftydev/io';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { sqliteBuiltins } from '@riftydev/net/internal/sqlite-builtins';
// Its public entry registers every runtime-js group.
import '@riftydev/runtime-js';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';

registerBuiltins([netBuiltins, sqliteBuiltins]);

const THREW = Symbol('threw');

/** The value a read gives, or `[THREW, feature]` for a read that throws. */
function read(get: () => unknown): unknown {
  try {
    return get();
  } catch (error) {
    return [THREW, String((error as { feature?: unknown }).feature ?? error)];
  }
}

/** The gap a loud function names when called (a loud Proxy makes a new one per read); none for a
 * function that returns or throws anything else. */
function gap(fn: unknown): string | undefined {
  try {
    (fn as () => unknown)();
  } catch (error) {
    const feature = (error as { feature?: unknown }).feature;
    if (typeof feature === 'string') return feature;
  }
  return undefined;
}

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && a[0] === THREW)
    return Array.isArray(b) && b[0] === THREW && a[1] === b[1];
  if (typeof a !== 'function' || typeof b !== 'function') return false;
  // Distinct functions only from a loud Proxy: the same named gap.
  const named = gap(a);
  return named !== undefined && named === gap(b);
}

it("every shipped builtin links Node's names; each reads what its property reads", async () => {
  const modules = listBuiltins();
  const files: Record<string, string> = { '/work/package.json': '{}' };
  for (const [i, module] of modules.entries()) {
    const names = nodeBuiltinExports[module];
    expect(names, `node:${module} has no generated row`).toBeDefined();
    const list = names ? names.split(' ') : [];
    files[`/work/m${i}.mjs`] = [
      `import def, * as ns from 'node:${module}';`,
      `import { ${list.map((name, j) => `${name} as b${j}`).join(', ')} } from 'node:${module}';`,
      'export { def, ns };',
      `export const named = () => [${list.map((_, j) => `() => b${j}`).join(', ')}];`,
    ].join('\n');
  }
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  const differ: string[] = [];
  for (const [i, module] of modules.entries()) {
    const list = nodeBuiltinExports[module]?.split(' ').filter(Boolean) ?? [];
    const m = (await loader.import(`./m${i}.mjs`, '/work/main.mjs')) as {
      def: Record<string, unknown>;
      ns: Record<string, unknown>;
      named: () => (() => unknown)[];
    };
    const named = m.named();
    for (const [j, name] of list.entries()) {
      // A missing name reads `undefined` either way: the namespace must still carry it.
      if (!(name in m.ns)) differ.push(`node:${module} ${name} (not in ns)`);
      const property = read(() => m.def[name]);
      for (const [via, get] of [
        ['import', named[j] as () => unknown],
        ['ns', () => m.ns[name]],
      ] as const) {
        if (!same(read(get), property)) differ.push(`node:${module} ${name} (${via})`);
      }
    }
  }
  expect(differ).toEqual([]);
});
