// ADR-0623: a named import of any name Node v24.16.0 exports from a builtin rifty ships links, and
// reads what the default export's property reads (`undefined` for one rifty lacks). Node side: the
// generated list (`check:node-builtin-exports-drift` holds it to live Node; `process`: one fixed
// launch). Rifty side: every module the full composition registers (runtime-js's groups, net,
// sqlite); the isolate guest's own: `isolate-host/tests/node-builtin-names.test.ts`.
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

it("every shipped builtin links Node's names; each reads what its property reads", async () => {
  const files: Record<string, string> = { '/work/package.json': '{}' };
  for (const [name, text] of Object.entries(nodeBuiltinNamesProgram(listBuiltins()))) {
    files[`/work/${name}`] = text;
  }
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  const main = (await loader.import('./main.mjs', '/work/entry.mjs')) as { differ: string[] };
  expect(main.differ).toEqual([]);
});
