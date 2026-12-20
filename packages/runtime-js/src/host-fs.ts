import { AbortError } from './internal/abort-error.ts';
import { invalidArgType } from './internal/node-received.ts';
import type {
  FsOperation,
  FsReadEncoding,
  FsResult,
  RuntimeEffects,
  RuntimeFsDirent,
  RuntimeFsStat,
  SerializedRuntimeError,
} from './protocol.ts';

/** `signal` stops only the caller's wait (ADR-0418, 2026-12-20): an op already sent runs to its end. */
export interface RuntimeFsOptions {
  readonly signal?: AbortSignal;
}

/** Worker VFS RPC. Relative paths anchor at `/`, independent of guest cwd.
 * Writes create parents and await checked persistence. New mutations/flush
 * return receipts; errors may carry `effects`. Peer loss means unknown effects.
 * Stat/dirent are plain VFS records, not Node Stats/Dirent instances.
 * Abort rejects Node's `AbortError` (cause: the signal's reason) without sending, or at once
 * while the Worker holds the op; that op still completes there, a mutation may be applied. */
export interface RuntimeFs {
  readFile(
    path: string,
    encoding: 'utf8' | { readonly encoding: 'utf8'; readonly signal?: AbortSignal },
  ): Promise<string>;
  // No `encoding`: options in a variable that may carry one must not type as bytes.
  readFile(
    path: string,
    options?: RuntimeFsOptions & { readonly encoding?: undefined },
  ): Promise<Uint8Array>;
  writeFile(path: string, data: string | Uint8Array, options?: RuntimeFsOptions): Promise<void>;
  readdir(path: string, options?: RuntimeFsOptions): Promise<readonly RuntimeFsDirent[]>;
  stat(path: string, options?: RuntimeFsOptions): Promise<RuntimeFsStat>;
  mkdir(
    path: string,
    options?: { readonly recursive?: boolean } & RuntimeFsOptions,
  ): Promise<RuntimeEffects>;
  rename(
    sourcePath: string,
    targetPath: string,
    options?: RuntimeFsOptions,
  ): Promise<RuntimeEffects>;
  rm(
    path: string,
    options?: { readonly recursive?: boolean; readonly force?: boolean } & RuntimeFsOptions,
  ): Promise<RuntimeEffects>;
  flush(options?: RuntimeFsOptions): Promise<RuntimeEffects>;
}

/** `options` without its `signal`, and the signal; anything else passes as given. */
export function splitSignal<T>(options: T): [Omit<T, 'signal'>, unknown] {
  if (options === null || typeof options !== 'object' || !('signal' in options))
    return [options, undefined];
  const { signal, ...rest } = options as T & { signal: unknown };
  return [rest, signal];
}

/**
 * `start()` raced against `signal`: aborted → Node's `AbortError`, before `start` runs or at the
 * abort. The started op settles unobserved; its outcome never reaches the caller (ADR-0418).
 */
export function untilAborted<T>(signal: unknown, start: () => Promise<T>): Promise<T> {
  if (signal === undefined) return start();
  // Node's `validateAbortSignal`.
  if (signal === null || typeof signal !== 'object' || !('aborted' in signal))
    return Promise.reject(
      invalidArgType('"options.signal" property', 'an instance of AbortSignal', signal),
    );
  // A plain listener (`AbortSignal.any` is above the Chrome 108 floor, ADR-0469): an earlier
  // listener's `stopImmediatePropagation()` hides the abort from this call.
  const abortable = signal as AbortSignal;
  const aborted = () => new AbortError(undefined, { cause: abortable.reason });
  if (abortable.aborted) return Promise.reject(aborted());
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(aborted());
    // A signal-shaped value that cannot subscribe throws here, before anything is sent.
    abortable.addEventListener('abort', abort, { once: true });
    let operation: Promise<T>;
    try {
      operation = start();
    } catch (error) {
      abortable.removeEventListener('abort', abort);
      throw error;
    }
    operation.then(resolve, reject).finally(() => abortable.removeEventListener('abort', abort));
  });
}

export function deserializeRuntimeError(
  error: SerializedRuntimeError,
): Error & SerializedRuntimeError {
  const result = new Error(error.message);
  return Object.assign(result, error);
}

/** One typed client for raw and project-scoped transports. */
export function createRuntimeFs(request: (operation: FsOperation) => Promise<FsResult>): RuntimeFs {
  async function value(operation: FsOperation, signal: unknown) {
    const result = await untilAborted(signal, () => request(operation));
    if (!result.ok) throw deserializeRuntimeError(result.error);
    return result.value;
  }
  async function receipt(operation: FsOperation, signal: unknown): Promise<RuntimeEffects> {
    const result = await value(operation, signal);
    if (
      result !== null &&
      typeof result === 'object' &&
      'applied' in result &&
      'persistence' in result
    )
      return result;
    throw new Error('Invalid filesystem receipt');
  }
  function readFile(path: string, encoding: FsReadEncoding): Promise<string>;
  function readFile(
    path: string,
    options?: RuntimeFsOptions & { readonly encoding?: undefined },
  ): Promise<Uint8Array>;
  async function readFile(
    path: string,
    options?: FsReadEncoding | RuntimeFsOptions,
  ): Promise<string | Uint8Array> {
    const [rest, signal] = splitSignal(options);
    // `{ signal }` alone reads bytes, as Node's `readFile(path, { signal })`.
    const encoding =
      typeof rest === 'object' &&
      rest !== null &&
      (rest as { encoding?: unknown }).encoding === undefined
        ? undefined
        : (rest as FsReadEncoding | undefined);
    const result = await value(
      { op: 'readFile', path, ...(encoding === undefined ? {} : { encoding }) } as FsOperation,
      signal,
    );
    if (encoding === undefined && result instanceof Uint8Array) return result;
    if (encoding !== undefined && typeof result === 'string') return result;
    throw new Error('Invalid filesystem read response');
  }
  return {
    readFile,
    async writeFile(path, data, options) {
      if (typeof data !== 'string' && !(data instanceof Uint8Array))
        throw new TypeError('fs.writeFile data must be string or Uint8Array');
      await value(
        {
          op: 'writeFile',
          path,
          data: typeof data === 'string' ? data : new Uint8Array(data),
        },
        splitSignal(options)[1],
      );
    },
    async readdir(path, options) {
      const result = await value({ op: 'readdir', path }, splitSignal(options)[1]);
      if (Array.isArray(result)) return result;
      throw new Error('Invalid filesystem directory response');
    },
    async stat(path, options) {
      const result = await value({ op: 'stat', path }, splitSignal(options)[1]);
      if (
        result !== null &&
        typeof result === 'object' &&
        'isFile' in result &&
        'isDirectory' in result
      )
        return result;
      throw new Error('Invalid filesystem stat response');
    },
    mkdir(path, options) {
      const [rest, signal] = splitSignal(options);
      return receipt(
        { op: 'mkdir', path, ...(rest === undefined ? {} : { options: rest }) },
        signal,
      );
    },
    rename: (sourcePath, targetPath, options) =>
      receipt({ op: 'rename', sourcePath, targetPath }, splitSignal(options)[1]),
    rm(path, options) {
      const [rest, signal] = splitSignal(options);
      return receipt({ op: 'rm', path, ...(rest === undefined ? {} : { options: rest }) }, signal);
    },
    flush: (options) => receipt({ op: 'flush' }, splitSignal(options)[1]),
  };
}
