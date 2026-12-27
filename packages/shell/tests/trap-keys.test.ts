/**
 * Ctrl-C reaches every shell of the foreground group. Readings: dash 0.5.12 (`sh`) and an
 * interactive bash 5.3.9 (`bash`), each on its own PTY, 2026-12-27.
 */
import type { SignalName } from '@riftydev/io';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { Shell } from '../src/shell.ts';
import type { ForegroundSignals, RunOptions } from '../src/types.ts';

/** `terminal`: the key goes to what joined the foreground. `process`: the sh is a Worker, its process gets it. */
async function press(line: string, by: 'terminal' | 'process', sh: boolean) {
  const programs = new Set<(signal: SignalName) => void>();
  const run = new AbortController();
  const foreground: ForegroundSignals = {
    ending: 'SIGTERM',
    join(deliver) {
      programs.add(deliver);
      return (diedOf) => {
        programs.delete(deliver);
        if (diedOf === 'SIGINT' && programs.size === 0) run.abort();
      };
    },
  };
  let listener: (() => void) | undefined;
  const listenInt: RunOptions['listenInt'] = (next) => {
    listener = next;
  };
  const key = (): void => {
    if (by === 'process' && listener) listener();
    else if (programs.size === 0) run.abort();
    for (const deliver of [...programs]) deliver('SIGINT');
  };
  // A terminal runs a sh as a command of its own shell.
  const nested = sh && by === 'terminal';
  const shell = new Shell({
    fileSystem: new MemoryFsSync(),
    env: { LINE: line },
    ...(sh && !nested && { shName: 'sh' }),
  });
  let out = '';
  let keys = 0;
  const result = await shell.run(nested ? 'sh -c "$LINE"' : line, {
    signal: run.signal,
    awaitAbortSettlement: true,
    ...(by === 'terminal' ? { foreground } : { listenInt }),
    onChunk: (chunk) => {
      out += chunk;
      if (out.split('READY').length - 1 === keys) return;
      keys++;
      setTimeout(key, 20);
    },
  });
  expect(programs.size).toBe(0);
  expect(listener).toBeUndefined();
  return [out, result.exit.signal ?? result.exitCode];
}

const GOT = "trap 'echo got:$?' INT; ";
const CLEAN = "trap 'echo clean:$?' EXIT; ";
const SH: readonly [string, string, number | string][] = [
  [`${GOT}(echo READY; sleep .3); echo after:$?`, 'READY\ngot:130\nafter:130\n', 0],
  [`${GOT}x=$(echo READY >&2; sleep .3); echo after:$?`, 'READY\ngot:130\nafter:130\n', 0],
  [`${GOT}echo READY; sleep .3 | cat; echo after:$?`, 'READY\ngot:130\nafter:130\n', 0],
  [
    `${GOT}{ echo READY >&2; sleep .3; echo no; } | cat; echo after:$?`,
    'READY\ngot:130\nafter:130\n',
    0,
  ],
  [`${GOT}( (echo READY; sleep .3); echo no); echo after:$?`, 'READY\ngot:130\nafter:130\n', 0],
  [
    `${GOT}(trap - INT; echo READY; sleep .3; echo no); echo after:$?`,
    'READY\ngot:130\nafter:130\n',
    0,
  ],
  [
    `${GOT}(trap 'echo in; exit 5' INT; echo READY; sleep .3); echo after:$?`,
    'READY\nin\ngot:5\nafter:5\n',
    0,
  ],
  [
    `${GOT}(trap 'echo in' INT; echo READY; sleep .3; echo more:$?); echo after:$?`,
    'READY\nin\nmore:130\ngot:0\nafter:0\n',
    0,
  ],
  [
    `${GOT}(trap 'echo no' EXIT; echo READY; sleep .3); echo after:$?`,
    'READY\ngot:130\nafter:130\n',
    0,
  ],
  [
    "trap 'echo clean:$?' EXIT; trap 'exit 9' INT; echo READY; sleep .3 | cat; echo no",
    'READY\nclean:9\n',
    9,
  ],
  ["trap 'echo got; exit 5' INT; echo READY; while :; do (sleep .1); done", 'READY\ngot\n', 5],
  ["(trap 'echo in; exit 5' INT; echo READY; sleep .3); echo no", 'READY\nin\n', 'SIGINT'],
  [`(${CLEAN}echo READY; sleep .3); echo no; trap '' INT`, 'READY\n', 'SIGINT'],
  ["trap 'echo got; exit 5' INT; echo READY; while :; do i=1; done", 'READY\ngot\n', 5],
  [
    `${GOT}echo READY; sleep .3; echo READY; sleep .3; echo after`,
    'READY\ngot:130\nREADY\ngot:130\nafter\n',
    0,
  ],
  [
    "trap '' INT; (echo READY; sleep .1; echo sub) | cat; echo after:$?",
    'READY\nsub\nafter:0\n',
    0,
  ],
];
for (const by of ['terminal', 'process'] as const)
  it.each(SH)(`sh, the key to its ${by}: %s`, async (line, out, end) => {
    expect(await press(line, by, true)).toEqual([out, end]);
  });

it.each([
  [`${GOT}sh -c 'echo READY; sleep .3; echo no'; echo after:$?`, 'READY\ngot:130\nafter:130\n', 0],
  [
    `${GOT}(sh -c 'echo READY; sleep .3; echo no'; echo no); echo after:$?`,
    'READY\ngot:130\nafter:130\n',
    0,
  ],
  [`sh -c 'trap "echo in; exit 6" INT; echo READY; sleep .3'; echo no`, 'READY\nin\n', 'SIGINT'],
  [
    `trap '' INT; sh -c 'trap "echo no" INT; echo READY; sleep .1; echo in'; echo after:$?`,
    'READY\nin\nafter:0\n',
    0,
  ],
] as const)('sh, a nested sh in its terminal: %s', async (line, out, end) => {
  expect(await press(line, 'terminal', true)).toEqual([out, end]);
});

it.each([
  [`${GOT}(echo READY; sleep .3); echo after:$?`, 'READY\nafter:130\n', 0],
  [`${GOT}echo READY; sleep .3 | cat; echo after:$?`, 'READY\nafter:130\n', 0],
  [`${GOT}x=$(echo READY >&2; sleep .3); echo after:$?`, 'READY\ngot:130\nafter:130\n', 0],
  [`(trap 'echo in; exit 5' INT; echo READY; sleep .3); echo after:$?`, 'READY\nin\nafter:5\n', 0],
  [`${GOT}echo READY; for i in 1 2; do sleep .3; echo no; done; echo no`, 'READY\n', 'SIGINT'],
  [`${GOT}echo READY; for i in 1 2; do (sleep .3); done; echo no`, 'READY\n', 'SIGINT'],
  [`${GOT}echo READY; for i in 1 2; do x=$(sleep .1); echo $i; done`, 'READY\ngot:130\n1\n2\n', 0],
  // A ( ) or a stage that dies of the key runs its EXIT: `$?` is of the command before.
  [`(${CLEAN}false; echo READY; sleep .3); echo no`, 'READY\nclean:0\n', 'SIGINT'],
  [`${GOT}(${CLEAN}echo READY; sleep .3); echo after:$?`, 'READY\nclean:0\nafter:130\n', 0],
  [`(trap 'echo clean; exit 7' EXIT; echo READY; sleep .3) || echo no`, 'READY\nclean\n', 'SIGINT'],
  [`(${CLEAN}echo READY; while :; do :; done); echo no`, 'READY\nclean:0\n', 'SIGINT'],
  [`echo a | (${CLEAN}echo READY; sleep .3); echo no`, 'READY\nclean:0\n', 'SIGINT'],
  [`f() { (${CLEAN}echo READY; sleep .3); echo no; }; f; echo no`, 'READY\nclean:0\n', 'SIGINT'],
  [`(${CLEAN}(echo READY; sleep .3); echo no); echo no`, 'READY\nclean:0\n', 'SIGINT'],
  [`${CLEAN}echo READY; sleep .3; echo no`, 'READY\n', 'SIGINT'],
  // Its own words alone: the key is the shell's.
  [
    `trap 'echo got; n=1' INT; n=0; echo READY; while [ $n = 0 ]; do :; done; echo $?:$n`,
    'READY\ngot\n0:1\n',
    0,
  ],
] as const)('a typed bash line: %s', async (line, out, end) => {
  expect(await press(line, 'terminal', false)).toEqual([out, end]);
});
