/**
 * What stands for a process of its own in a terminal line (`sh -c`, `xargs`) has no listener: a key
 * ends it, its programs finish. Readings: bash 5.3 and GNU findutils 4.10 on a PTY, 2026-12-24.
 */
import type { SignalName } from '@riftydev/io';
import { expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import type { ForegroundSignals } from '../src/types.ts';

/** Each `node <name> <turns> [status]` catches the key and exits `turns` later, with 0 or `status`. */
async function press(line: string, key: SignalName, running: number) {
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
  const did: string[] = [];
  let pressed = false;
  const shell = new Shell();
  shell.registerCommand('node', async ([name, turns, status = '0'], ctx) => {
    did.push(`${name} runs`);
    if (pressed) return 0;
    let leave: ((diedOf: string | null) => void) | undefined;
    await new Promise<void>((resolve) => {
      leave = ctx.foreground?.join(() => resolve());
    });
    for (let i = 0; i < Number(turns); i++) await new Promise((next) => setTimeout(next, 5));
    did.push(`${name} ${ctx.signal?.aborted ? 'cut' : 'stops'}`);
    leave?.(null);
    return Number(status);
  });
  const done = shell.run(line, { foreground, signal: run.signal, awaitAbortSettlement: true });
  await expect.poll(() => programs.size).toBe(running);
  pressed = true;
  for (const deliver of [...programs]) deliver(key);
  const { exitCode, stderr } = await done;
  return { did, exitCode, stderr };
}

it.each([
  ["printf 'a 1\\nb 1\\n' | xargs -L1 node; node after 1", 1, ['a runs', 'a stops']],
  [
    "printf 'a 1\\nb 9\\nc 1\\n' | xargs -L1 -P2 node; node after 1",
    2,
    ['a runs', 'b runs', 'a stops', 'b stops'],
  ],
  // A dead xargs does not say that a program exited with 255.
  [
    "printf 'a 1 255\\nb 9\\n' | xargs -L1 -P2 node; node after 1",
    2,
    ['a runs', 'b runs', 'a stops', 'b stops'],
  ],
  ["sh -c 'node a 1; node b 1'; node after 1", 1, ['a runs', 'a stops']],
  // A shell around the `exec`'s own is still a shell.
  ['sh -c \'sh -c "exec node a 1"; node b 1\'; node after 1', 1, ['a runs', 'a stops']],
  ["sh -c '(exec node a 1); node b 1'; node after 1", 1, ['a runs', 'a stops']],
  ["sh -c 'true | exec node a 1' && node after 1", 1, ['a runs', 'a stops']],
] as const)('Ctrl-C: %s', async (line, running, did) => {
  expect(await press(line, 'SIGINT', running)).toEqual({ did, exitCode: 130, stderr: '' });
});

// The shell is that program now: it caught the key, and the line goes on.
it.each([
  "sh -c 'exec node a 1' && node after 1",
  "sh -c 'exec node a 1 2>log' && node after 1",
  `sh -c 'exec sh -c "exec node a 1"' && node after 1`,
  "sh -c 'exec env A=1 node a 1' && node after 1",
])('Ctrl-C: %s', async (line) => {
  expect(await press(line, 'SIGINT', 1)).toEqual({
    did: ['a runs', 'a stops', 'after runs'],
    exitCode: 0,
    stderr: '',
  });
});

it('Ctrl-\\ ends xargs with 131, and only it', async () => {
  const line = "printf 'a 1\\nb 1\\n' | xargs -L1 node; exit $?";
  expect(await press(line, 'SIGQUIT', 1)).toEqual({
    did: ['a runs', 'a stops'],
    exitCode: 131,
    stderr: '',
  });
});
