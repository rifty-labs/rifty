import { type ForegroundSignals, type ProcessExit, Shell } from '@riftydev/shell';
import { describe, expect, it } from 'vitest';
import { runCapturedShellCommand, runNestedShellCommand } from './run-nested-shell-command.ts';

function context(signal?: AbortSignal) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    ctx: {
      cwd: '/',
      env: {},
      stdout: { write: (chunk: string) => stdout.push(chunk) },
      stderr: { write: (chunk: string) => stderr.push(chunk) },
      signal,
      isTTY: true,
    },
    stdout,
    stderr,
  };
}

describe('runNestedShellCommand', () => {
  it('preserves the exact selected result through a real nested Shell', async () => {
    const shell = new Shell();
    let markerRuns = 0;
    shell.registerCommand(
      'terminated',
      async (): Promise<ProcessExit> => ({ code: null, signal: 'SIGTERM' }),
    );
    shell.registerCommand('marker', async () => {
      markerRuns += 1;
      return 0;
    });
    const { ctx } = context();

    await expect(runNestedShellCommand(shell, 'terminated && marker', ctx)).resolves.toEqual({
      code: null,
      signal: 'SIGTERM',
    });
    expect(markerRuns).toBe(0);
  });

  it('waits for an owned child and retains its physical SIGTERM on abort', async () => {
    const shell = new Shell();
    const abort = new AbortController();
    shell.registerCommand(
      'child',
      (_args, ctx) =>
        new Promise<ProcessExit>((resolve) =>
          ctx.signal?.addEventListener('abort', () => resolve({ code: null, signal: 'SIGTERM' }), {
            once: true,
          }),
        ),
    );
    const { ctx } = context(abort.signal);

    const run = runNestedShellCommand(shell, 'child', ctx);
    abort.abort();

    await expect(run).resolves.toEqual({ code: null, signal: 'SIGTERM' });
  });

  it('runs the body on the stage it is in: `npm run x 2>/dev/null` leaves stderr no terminal', async () => {
    const shell = new Shell();
    const seen: unknown[] = [];
    shell.registerCommand('probe', async (_args, ctx) => {
      seen.push([ctx.isTTY, ctx.stderrIsTTY]);
      return 0;
    });
    const { ctx } = context();
    await runNestedShellCommand(shell, 'probe; probe 1>&2', { ...ctx, stderrIsTTY: false });
    expect(seen).toEqual([
      [true, false],
      [false, false],
    ]);
  });
});

it.each([
  ['SIGWINCH', { code: 0, signal: null, stdout: 'done\n', stderr: '' }],
  // Node alone ignores it.
  ['SIGPIPE', { code: null, signal: 'SIGPIPE', stdout: '', stderr: '' }],
  ['SIGTERM', { code: null, signal: 'SIGTERM', stdout: '', stderr: '' }],
] as const)("a package's script goes on after %s as its signal lets it", async (sent, exit) => {
  let deliver: Parameters<ForegroundSignals['join']>[0] = () => {};
  const foreground: ForegroundSignals = {
    ending: 'SIGTERM',
    join: (to) => {
      deliver = to;
      return () => {};
    },
  };
  const at = { cwd: '/', env: {}, foreground };
  const run = runCapturedShellCommand(new Shell(), 'sleep 0.05; echo done', at);
  deliver(sent);
  expect(await run).toEqual(exit);
});
