import type { spawn as nodeSpawn } from 'node:child_process';
import { beforeAll, expect, it } from 'vitest';
import { installChildCommandExecutor } from '../../packages/runtime-js/src/internal/index.ts';
import { createShellChildCommands } from '../../packages/shell/src/child-commands.ts';
import { MemoryFsSync, linkView, setSyncMirror } from '../../packages/vfs/src/internal/index.ts';
import { reference } from '../fixtures/real-tools/index.ts';
import { PROGRAM, SIGNALS, rows, sent } from '../fixtures/real-tools/signals-by-pid.ts';

/** Whose a signal by pid is after `exec`, of `env` and of `timeout` (compat process.md). */
const real = reference('signals-by-pid', rows);
const fs = new MemoryFsSync();
const view = linkView(fs);
let riftySpawn: typeof nodeSpawn;
beforeAll(async () => {
  fs.mkdirSync('/work', { recursive: true });
  fs.writeFileSync('/work/k.cjs', new TextEncoder().encode(PROGRAM));
  await import('../../packages/runtime-js/src/builtins/index.ts');
  await import('../../packages/runtime-js/src/module-loader/loader.ts');
  setSyncMirror(view);
  installChildCommandExecutor(createShellChildCommands({ fileSystem: () => view }));
  const { spawn } = await import('../../packages/runtime-js/src/builtins/child_process.ts');
  riftySpawn = spawn as unknown as typeof nodeSpawn;
});
const both = (launch: string, signal: string) =>
  Promise.all([real(`${launch}, ${signal}`), sent(riftySpawn, '/work', launch, signal)]);
const exits4 = (signal: string): string => `UP\nheard SIG${signal}\n4 null`;

it.each(["sh -c 'exec node'", 'env node'])('a signal by pid: %s', async (launch) => {
  await Promise.all(
    SIGNALS.map(async (signal) => {
      const [node, rifty] = await both(launch, signal);
      expect.soft(rifty, signal).toBe(node);
    }),
  );
});

it("a signal by pid, GNU's timeout: the signal of its -s", async () => {
  const [gnu, rifty] = await both('timeout -s USR2', 'USR2');
  expect(rifty).toBe(gnu);
});

it.each(['timeout', "sh -c 'exec timeout'"])(
  "a signal by pid, GNU's timeout: %s",
  async (launch) => {
    await Promise.all(
      SIGNALS.map(async (signal) => {
        const [gnu, rifty] = await both(launch, signal);
        // parity: none for four of them (declared, compat process.md): GNU's dies alone of USR1, USR2
        // and PIPE, its program lives on, unheard; ALRM is the end of its time.
        if (['USR1', 'USR2', 'PIPE', 'ALRM'].includes(signal)) {
          expect.soft(rifty, signal).toBe(exits4(signal));
          expect.soft(gnu, `GNU: ${signal}`).not.toBe(rifty);
        } else expect.soft(rifty, signal).toBe(gnu);
      }),
    );
  },
);
