import {
  listBuiltins,
  loadBuiltin,
  readLinesInterface,
  registerBuiltin,
  registerBuiltins,
} from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { groupHooks } from '../../internal/group-hooks.ts';
import { baseBuiltins } from './base.ts';
import { childProcessBuiltins } from './child-process.ts';
import { nodeTestBuiltins } from './node-test.ts';
import { readlineBuiltins } from './readline.ts';
import { vmBuiltins } from './vm.ts';
import { wasiBuiltins } from './wasi.ts';
import { webStreamsBuiltins } from './web-streams.ts';
import { workerThreadsBuiltins } from './worker-threads.ts';
import { zlibBuiltins } from './zlib.ts';

it("keeps a host's modules when a public entry loads into a realm with a list", async () => {
  registerBuiltins([
    baseBuiltins,
    childProcessBuiltins,
    workerThreadsBuiltins,
    readlineBuiltins,
    webStreamsBuiltins,
    vmBuiltins,
    wasiBuiltins,
    zlibBuiltins,
    nodeTestBuiltins,
  ]);
  const names = listBuiltins();
  const { loadQuickjs, zlib } = groupHooks;
  expect(loadQuickjs).toBeDefined();
  expect(zlib).toBeDefined();
  const readLines = readLinesInterface;
  expect(readLines).toBeDefined();
  const own = Object.fromEntries(names.map((name) => [name, { own: name }]));
  for (const name of names) registerBuiltin(name, () => own[name]);

  const { createModuleLoader } = await import('../../module-loader/index.ts');
  createModuleLoader(new MemoryFsSync());
  await import('../../ipc/install-process.ts');

  expect(listBuiltins()).toEqual(names);
  for (const name of names) expect(loadBuiltin(name), name).toBe(own[name]);
  expect(groupHooks.loadQuickjs).toBe(loadQuickjs);
  expect(groupHooks.zlib).toBe(zlib);
  expect(readLinesInterface).toBe(readLines);
});
