import type { LineReader } from './fds.ts';
import type { StdinReader } from './types.ts';

/**
 * A command's input: a read that names no signal of its own ends with the line, by throwing the
 * line's reason. Not by `null`: at an end of input `wc` prints its count, a signal prints nothing.
 */
export function interruptible(
  reader: StdinReader & Partial<LineReader>,
  line: AbortSignal,
): StdinReader & Partial<LineReader> {
  const read = async (length?: number): Promise<Uint8Array | null> => {
    const chunk = await reader.read(line, length);
    line.throwIfAborted(); // what was read is dropped too, as `^C` drops the terminal's input
    return chunk;
  };
  return {
    // Not a tick later than the reader's own: `xargs` weighs its end against that of a program.
    read: (signal, length) => (signal ? reader.read(signal, length) : read(length)),
    ...(reader.ready && { ready: () => reader.ready!() }),
    // `read` of a `sh -c` line takes a line of a file at once, not by the byte.
    ...(reader.until && { until: (delimiter: number) => reader.until!(delimiter) }),
    ...(reader.giveBack && { giveBack: reader.giveBack }),
  };
}
