// ADR-0621: each group's absence stands in for exactly its modules.
import {
  type BuiltinGroup,
  childProcessAbsent,
  readlineAbsent,
  vmAbsent,
  wasiAbsent,
  workerThreadsAbsent,
  zlibAbsent,
} from '@riftydev/io';
import { expect, it } from 'vitest';
import { vmModule } from '../vm/group.ts';
import { childProcessBuiltins } from './child-process.ts';
import { readlineBuiltins } from './readline.ts';
import { wasiBuiltins } from './wasi.ts';
import { workerThreadsBuiltins } from './worker-threads.ts';
import { zlibBuiltins } from './zlib.ts';

it('an absence group names the modules of its group, in order', () => {
  const pairs: [BuiltinGroup, BuiltinGroup][] = [
    [childProcessAbsent, childProcessBuiltins],
    [workerThreadsAbsent, workerThreadsBuiltins],
    [readlineAbsent, readlineBuiltins],
    // `groups/vm.ts` registers this one.
    [vmAbsent, vmModule],
    [wasiAbsent, wasiBuiltins],
    [zlibAbsent, zlibBuiltins],
  ];
  for (const [absent, group] of pairs)
    expect(Object.keys(absent.builtins)).toEqual(Object.keys(group.builtins));
});
