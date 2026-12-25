/** One realm runs a no-COI project's commands one after another: none keeps what it read from. */
import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

it("lets go of a finished command's stdin", { timeout: 60_000 }, () => {
  const code = `
    import { openCommandStdio } from ${JSON.stringify(new URL('./command-stdio.ts', import.meta.url).href)};
    import { riftyProcess } from ${JSON.stringify(new URL('../builtins/process.ts', import.meta.url).href)};
    const open = () => {
      openCommandStdio({ read: async () => null });
      return new WeakRef(riftyProcess.stdin);
    };
    const all = Array.from({ length: 5 }, open);
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      global.gc();
    }
    console.log(all.filter((stdin) => stdin.deref() !== undefined).length);
  `;
  const args = ['--expose-gc', '--import', 'tsx', '--input-type=module', '-e', code];
  // The last one is the process's own still.
  expect(execFileSync(process.execPath, args, { encoding: 'utf8' }).trim()).toBe('1');
});
