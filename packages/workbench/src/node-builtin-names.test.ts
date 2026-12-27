// ADR-0623: a named import of any name Node v24.16.0 exports from a builtin rifty ships links, and
// reads what the default export's property reads (`undefined` for one rifty lacks). Node side: the
// generated list (`check:node-builtin-exports-drift` holds it to live Node; `process`: one fixed
// launch). Rifty side: every module the full composition registers (runtime-js's groups, net,
// sqlite); the isolate guest's own: `isolate-host/tests/node-builtin-names.test.ts`.
import { readFileSync } from 'node:fs';
import { listBuiltins, registerBuiltins } from '@riftydev/io';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { sqliteBuiltins } from '@riftydev/net/internal/sqlite-builtins';
// Its public entry registers every runtime-js group.
import '@riftydev/runtime-js';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { nodeBuiltinNamesProgram } from './node-builtin-names.test-fixture.ts';

registerBuiltins([netBuiltins, sqliteBuiltins]);

async function program() {
  const files: Record<string, string> = { '/work/package.json': '{}' };
  for (const [name, text] of Object.entries(nodeBuiltinNamesProgram(listBuiltins()))) {
    files[`/work/${name}`] = text;
  }
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  return (await loader.import('./main.mjs', '/work/entry.mjs')) as {
    differ: string[];
    missing: Record<string, string[]>;
    threw: string[];
  };
}

it("every shipped builtin links Node's names; each reads what its property reads", async () => {
  const { differ, threw } = await program();
  expect(differ).toEqual([]);
  // A package takes a branch by a name it reads: a refusal waits for the call.
  expect(threw).toEqual([]);
});

/** A browser host gives these (its own classes); no list of this process has them. */
const HOSTED: Record<string, readonly string[]> = {
  http: ['WebSocket', 'CloseEvent', 'MessageEvent'],
  url: ['URLPattern'],
};

// The compat table is the list: a name that comes leaves it, and none is added.
it('a name of Node that reads undefined stands in the compat table, and only such a name', async () => {
  const text = readFileSync(
    new URL('../../../docs/public/compat/modules.md', import.meta.url),
    'utf8',
  );
  const table = text
    .split("## Names of Node's built-ins that read `undefined`\n")[1]
    ?.split('\n## ')[0];
  const declared: Record<string, string[]> = {};
  for (const [, module, names] of table?.matchAll(/^\| `([^`]+)` \| `([^`]+)` \|$/gmu) ?? []) {
    declared[module as string] = (names as string).split(' ');
  }
  const missing: Record<string, string[]> = {};
  for (const [module, names] of Object.entries((await program()).missing)) {
    // `process.exitCode`, `fs.lchmod` on Linux: `undefined` is Node's own answer.
    const node = process.getBuiltinModule(`node:${module}`) as unknown as Record<string, unknown>;
    const left = names.filter(
      (name) => node[name] !== undefined && !HOSTED[module]?.includes(name),
    );
    if (left.length > 0) missing[module] = left;
  }
  expect(missing).toEqual(declared);
});
