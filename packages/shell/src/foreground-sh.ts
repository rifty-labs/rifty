/** What the terminal's shell runs itself, with no process of its own: a `sh -c` line, `xargs`. */
import { SIGNALS, type SignalName } from '@riftydev/io';
import { IGNORED } from './processes.ts';
import type { CommandContext, ForegroundSignals, ProcessExit } from './types.ts';

/** What its own run gets: the command's terminal, and the run's own cancel and foreground. */
type ShScope = Pick<
  CommandContext,
  | 'signal'
  | 'detached'
  | 'foreground'
  | 'isTTY'
  | 'stderrIsTTY'
  | 'outputs'
  | 'cols'
  | 'rows'
  | 'stdin'
  | 'terminal'
  | 'terminalInput'
  | 'hostRun'
> & { readonly process?: number; readonly awaitAbortSettlement: true };

/**
 * Runs it as the process it stands for: `sh` listens for no signal, so a key ends it whatever its
 * programs make of the same key. It starts nothing more (`died`), and stops once they have ended.
 */
export async function runForegroundSh(
  ctx: CommandContext,
  run: (scope: ShScope, died: () => boolean) => Promise<ProcessExit>,
): Promise<ProcessExit> {
  const { foreground, signal } = ctx;
  const scope: ShScope = {
    signal,
    detached: ctx.detached,
    isTTY: ctx.isTTY,
    stderrIsTTY: ctx.stderrIsTTY,
    outputs: ctx.outputs,
    cols: ctx.cols,
    rows: ctx.rows,
    stdin: ctx.stdin,
    terminal: ctx.terminal,
    ...(ctx.terminalInput ? { terminalInput: ctx.terminalInput } : {}),
    ...(ctx.process ? { process: ctx.process.pid } : {}),
    hostRun: ctx.hostRun,
    awaitAbortSettlement: true,
  };
  if (foreground === undefined) return run(scope, () => false);
  const line = new AbortController();
  const cancel = (): void => line.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  let died: SignalName | undefined;
  let programs = 0;
  const own: ForegroundSignals = {
    outer: foreground,
    get ending() {
      return foreground.ending;
    },
    join(deliver) {
      programs++;
      const leave = foreground.join((sent) => {
        if (!IGNORED.has(sent)) died ??= sent;
        deliver(sent);
      });
      return (diedOf) => {
        if (--programs === 0 && died !== undefined) line.abort();
        leave(died ?? diedOf);
      };
    },
  };
  try {
    const exit = await run(
      { ...scope, signal: line.signal, foreground: own },
      () => died !== undefined,
    );
    if (died === undefined) return exit;
    if (died === 'SIGINT') return { code: null, signal: died };
    return { code: 128 + SIGNALS[died], signal: null };
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
