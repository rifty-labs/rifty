import type { StdinReader } from './types.ts';

/**
 * A command's input: a read that names no signal of its own ends with the line, by throwing the
 * line's reason. Not by `null`: at an end of input `wc` prints its count, a signal prints nothing.
 */
export function interruptible(reader: StdinReader, line: AbortSignal): StdinReader {
  const read = async (length?: number): Promise<Uint8Array | null> => {
    const chunk = await reader.read(line, length);
    if (chunk === null) line.throwIfAborted();
    return chunk;
  };
  return {
    // Not a tick later than the reader's own: `xargs` weighs its end against that of a program.
    read: (signal, length) => (signal ? reader.read(signal, length) : read(length)),
    ...(reader.ready && { ready: () => reader.ready!() }),
  };
}
