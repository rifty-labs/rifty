import { afterEach, describe, expect, it } from 'vitest';
import { riftyProcess } from '../builtins/process.ts';
import { openCommandStdio } from '../internal/command-stdio.ts';
import { installConsole } from './console.ts';

// A reused no-COI realm runs each command as its own process over one process object
// (`openCommandStdio` + `installConsole` per command): Node gives each process a fresh global
// console, so a command's colours come from its own `process.stdout`, never an earlier command's.
describe('installConsole over a reused process object', () => {
  const restores: (() => void)[] = [];
  afterEach(() => {
    for (const restore of restores.splice(0).reverse()) restore();
  });

  const command = (): string[] => {
    openCommandStdio(undefined);
    const lines: string[] = [];
    restores.push(installConsole({ stdout: (t) => lines.push(t), stderr: (t) => lines.push(t) }));
    return lines;
  };

  it("decides by the command's own stdout", () => {
    const env = riftyProcess.env as Record<string, string | undefined>;
    const forced = env.FORCE_COLOR;
    Reflect.deleteProperty(env, 'FORCE_COLOR');
    restores.push(() => {
      if (forced !== undefined) env.FORCE_COLOR = forced;
    });

    const first = command();
    // The first program makes its stdout a TTY (Node: `isTTY` and no `getColorDepth` colours).
    (riftyProcess.stdout as { isTTY?: boolean }).isTTY = true;
    console.log(200);
    expect(first).toEqual(['\x1b[33m200\x1b[39m\n']);
    restores.pop()?.();

    const second = command();
    console.log(200);
    expect(second).toEqual(['200\n']);
  });
});
