/** A `sh -c` line the terminal's shell runs itself, with no process of its own. */
import { SIGNALS, type SignalName } from '@riftydev/io/internal/primitives';
import type { CommandContext, ForegroundSignals, ProcessExit } from './types.ts';

/**
 * Runs it as the process it stands for: `sh` listens for no signal, so a key ends it whatever its
 * program makes of the same key. Its line stops once that program has ended.
 */
export async function runForegroundSh(
  ctx: CommandContext,
  run: (scope: Pick<CommandContext, 'signal' | 'foreground'>) => Promise<ProcessExit>,
): Promise<ProcessExit> {
  const { foreground, signal } = ctx;
  if (foreground === undefined) return run({ signal });
  const line = new AbortController();
  const cancel = (): void => line.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  let died: SignalName | undefined;
  const own: ForegroundSignals = {
    get ending() {
      return foreground.ending;
    },
    join(deliver) {
      const leave = foreground.join((sent) => {
        died ??= sent;
        deliver(sent);
      });
      return (diedOf) => {
        if (died !== undefined) line.abort();
        leave(died ?? diedOf);
      };
    },
  };
  try {
    const exit = await run({ signal: line.signal, foreground: own });
    if (died === undefined) return exit;
    if (died === 'SIGINT') return { code: null, signal: died };
    return { code: 128 + SIGNALS[died], signal: null };
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
