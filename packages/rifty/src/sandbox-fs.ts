import type { RuntimeFs } from '@riftydev/runtime-js';
import { splitSignal, untilAborted } from '@riftydev/runtime-js/internal';

/**
 * Keep captured public FS handles live across the sandbox owner's replacement. A `signal` stops
 * only the caller's wait: the op and `mutate`'s bookkeeping of it run to their end (ADR-0418).
 * `current(signal)` gets it only as a send gate: a transport that waits reads it before sending.
 */
export function delegateSandboxFs(
  current: (sendGate: AbortSignal | undefined) => RuntimeFs,
  mutate: <T>(operation: () => Promise<T>) => Promise<T>,
): RuntimeFs {
  function readFile(
    path: string,
    encoding: 'utf8' | { readonly encoding: 'utf8'; readonly signal?: AbortSignal | undefined },
  ): Promise<string>;
  function readFile(
    path: string,
    options?: {
      readonly encoding?: null | undefined;
      readonly signal?: AbortSignal | undefined;
    } | null,
  ): Promise<Uint8Array>;
  function readFile(
    path: string,
    options?:
      | 'utf8'
      | { readonly encoding?: 'utf8' | null; readonly signal?: AbortSignal | undefined }
      | null,
  ): Promise<Uint8Array | string> {
    const [encoding, signal] = splitSignal(options);
    const fs = () => current(signal as AbortSignal | undefined);
    return untilAborted(signal, async () =>
      encoding === undefined
        ? fs().readFile(path)
        : fs().readFile(path, encoding as 'utf8' | { readonly encoding: 'utf8' }),
    );
  }
  /** `call` on the current fs, gated by the options' signal; the caller's wait races it. */
  function gated<T>(options: unknown, call: (fs: RuntimeFs) => Promise<T>): Promise<T> {
    const signal = splitSignal(options)[1];
    return untilAborted(signal, async () => call(current(signal as AbortSignal | undefined)));
  }
  return {
    readFile,
    writeFile: (path, data, options) =>
      gated(options, (fs) => mutate(() => fs.writeFile(path, data))),
    readdir: (path, options) => gated(options, (fs) => fs.readdir(path)),
    stat: (path, options) => gated(options, (fs) => fs.stat(path)),
    mkdir: (path, options) =>
      gated(options, (fs) => mutate(() => fs.mkdir(path, splitSignal(options)[0]))),
    rename: (source, target, options) =>
      gated(options, (fs) => mutate(() => fs.rename(source, target))),
    rm: (path, options) =>
      gated(options, (fs) => mutate(() => fs.rm(path, splitSignal(options)[0]))),
    flush: (options) => gated(options, (fs) => mutate(() => fs.flush())),
  };
}
