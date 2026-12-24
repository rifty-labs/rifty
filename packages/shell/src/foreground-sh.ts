/** What the terminal's shell runs itself, with no process of its own: a `sh -c` line, `xargs`. */
import { SIGNALS, type SignalName } from '@riftydev/io';
import type { CommandContext, ForegroundSignals, ProcessExit } from './types.ts';

/**
 * Runs it as the process it stands for: `sh` listens for no signal, so a key ends it whatever its
 * programs make of the same key. It starts nothing more (`died`), and stops once they have ended.
 */
export async function runForegroundSh(
  ctx: CommandContext,
  run: (
    scope: Pick<CommandContext, 'signal' | 'foreground'>,
    died: () => boolean,
  ) => Promise<ProcessExit>,
): Promise<ProcessExit> {
  const { foreground, signal } = ctx;
  if (foreground === undefined) return run({ signal }, () => false);
  const line = new AbortController();
  const cancel = (): void => line.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  let died: SignalName | undefined;
  let programs = 0;
  const own: ForegroundSignals = {
    get ending() {
      return foreground.ending;
    },
    join(deliver) {
      programs++;
      const leave = foreground.join((sent) => {
        died ??= sent;
        deliver(sent);
      });
      return (diedOf) => {
        if (--programs === 0 && died !== undefined) line.abort();
        leave(died ?? diedOf);
      };
    },
  };
  try {
    const exit = await run({ signal: line.signal, foreground: own }, () => died !== undefined);
    if (died === undefined) return exit;
    if (died === 'SIGINT') return { code: null, signal: died };
    return { code: 128 + SIGNALS[died], signal: null };
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
