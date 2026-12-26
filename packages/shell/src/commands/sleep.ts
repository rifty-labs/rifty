/**
 * `sleep` builtin — pause for the summed durations of its operands.
 *
 * Operands as GNU reads them (`_duration.ts`: `1.5`, `2m`, `infinity`); several SUM.
 * Exit 0 when the delay completes; 130 (128+SIGINT) when cancelled via
 * `ctx.signal` — the wait races the abort so Ctrl+C returns promptly (ADR-0089).
 * A non-numeric value or unknown suffix is a usage error (stderr + exit 1), NOT
 * a NotImplementedError: GNU sleep itself rejects these at parse time.
 */

import type { ShellCommand } from '../types.ts';
import { after, parseDuration } from './_duration.ts';

/** Race a `seconds` delay against `signal`; 0 on completion, 130 on abort. */
function delay(seconds: number, signal: AbortSignal | undefined): Promise<number> {
  return new Promise<number>((res) => {
    const cancel = after(seconds, () => {
      signal?.removeEventListener('abort', onAbort);
      res(0);
    });
    const onAbort = (): void => {
      cancel();
      res(130);
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export const sleep: ShellCommand = async (args, ctx) => {
  if (args.length === 0) {
    ctx.stderr.write('sleep: missing operand\n');
    return 1;
  }
  let total = 0;
  for (const a of args) {
    const secs = parseDuration(a);
    if (secs === null) {
      ctx.stderr.write(`sleep: invalid time interval '${a}'\n`);
      return 1;
    }
    total += secs;
  }
  return delay(total, ctx.signal);
};
