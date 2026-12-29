// ADR-0640: `import` of a builtin reads none of the files its members load at their first use, though it
// takes the value of every name. Every module the full composition registers; the reads are recorded.
import { listBuiltins, registerBuiltins } from '@riftydev/io';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { sqliteBuiltins } from '@riftydev/net/internal/sqlite-builtins';
import '@riftydev/runtime-js';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it, vi } from 'vitest';

const reads = vi.hoisted(() => {
  const names: string[] = [];
  const fs = process.getBuiltinModule('node:fs');
  const { readFileSync } = fs;
  fs.readFileSync = ((...args: Parameters<typeof readFileSync>) => {
    const file = /generated\/([\w-]+\.(?:js|wasm))$/u.exec(String(args[0]));
    if (file) names.push(file[1] as string);
    return readFileSync(...args);
  }) as typeof readFileSync;
  return names;
});

registerBuiltins([netBuiltins, sqliteBuiltins]);

/** The module itself is the file. */
const WHOLE: Record<string, string> = {
  _http_common: 'http-parser.wasm',
  assert: 'node-assert.js',
  cluster: 'node-members.js',
  domain: 'node-domain.js',
  // Behind `assert`, whose file it reads too.
  'node:test': 'node-test.js',
};
/** A file is read once a realm: whoever else reads one of these must come before those that are in it. */
const LAST = [...Object.keys(WHOLE), 'assert/strict', 'node:test/reporters'];

it('an import of a builtin reads no file of its members; the use of the name does', async () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({
    '/work/use.mjs': `
import * as all from 'node:net';
import { BlockList } from 'node:net';
import { syncBuiltinESMExports } from 'node:module';
syncBuiltinESMExports();
export const use = () => [new BlockList().rules, all.BlockList === BlockList];
`,
  });
  const loader = createModuleLoader(vfs, { cwd: '/work' });
  const read: Record<string, string> = {};
  // `dgram` is the file `net`'s classes are in: read here, it would hide their read below.
  const others = [...listBuiltins()].filter((name) => !LAST.includes(name) && name !== 'dgram');
  for (const name of [...others, ...LAST]) {
    const before = reads.length;
    // Some are registered with the prefix: `node:test`, `node:sqlite`.
    await loader.import(`node:${name.replace(/^node:/, '')}`, '/work/entry.mjs');
    if (reads.length > before) read[name] = reads.slice(before).join();
  }
  expect(read).toEqual(WHOLE);

  const { use } = (await loader.import('./use.mjs', '/work/entry.mjs')) as { use(): unknown };
  const before = reads.length;
  expect(before).toBe(Object.keys(WHOLE).length);
  expect(use()).toEqual([[], true]);
  expect(reads.slice(before)).toEqual(['node-sockets.js']);
});
