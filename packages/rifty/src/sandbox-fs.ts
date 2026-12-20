import type { RuntimeFs } from '@riftydev/runtime-js';
import { splitSignal, untilAborted } from '@riftydev/runtime-js/internal';

/**
 * Keep captured public FS handles live across the sandbox owner's replacement. A `signal` stops
 * only the caller's wait: the op and `mutate`'s bookkeeping of it run to their end (ADR-0418).
 */
export function delegateSandboxFs(
  current: () => RuntimeFs,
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
    return untilAborted(signal, async () =>
      encoding === undefined
        ? current().readFile(path)
        : current().readFile(path, encoding as 'utf8' | { readonly encoding: 'utf8' }),
    );
  }
  return {
    readFile,
    writeFile: (path, data, options) =>
      untilAborted(splitSignal(options)[1], () => mutate(() => current().writeFile(path, data))),
    readdir: (path, options) =>
      untilAborted(splitSignal(options)[1], async () => current().readdir(path)),
    stat: (path, options) =>
      untilAborted(splitSignal(options)[1], async () => current().stat(path)),
    mkdir(path, options) {
      const [rest, signal] = splitSignal(options);
      return untilAborted(signal, () => mutate(() => current().mkdir(path, rest)));
    },
    rename: (source, target, options) =>
      untilAborted(splitSignal(options)[1], () => mutate(() => current().rename(source, target))),
    rm(path, options) {
      const [rest, signal] = splitSignal(options);
      return untilAborted(signal, () => mutate(() => current().rm(path, rest)));
    },
    flush: (options) =>
      untilAborted(splitSignal(options)[1], () => mutate(() => current().flush())),
  };
}
