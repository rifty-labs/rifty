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
  readonly signal?: AbortSignal | undefined;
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
    encoding: 'utf8' | ({ readonly encoding: 'utf8' } & RuntimeFsOptions),
  ): Promise<string>;
  // No `encoding` (or Node's `null`): options in a variable that may carry one must not type as bytes.
  readFile(
    path: string,
    options?: (RuntimeFsOptions & { readonly encoding?: null | undefined }) | null,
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

// Page code: no io import (`@riftydev/io` stays out of the SDK page bundle, packed SDK proof).

/** Node v24.16.0 `AbortError`: `code` `ABORT_ERR`, `cause` the signal's reason. */
class AbortError extends Error {
  declare code: string;
  constructor(cause: unknown) {
    super('The operation was aborted', { cause });
    this.code = 'ABORT_ERR';
    this.name = 'AbortError';
  }
}

export function abortedBy(signal: { readonly reason?: unknown }): Error {
  return new AbortError(signal.reason);
}

/**
 * Node's `validateAbortSignal` error (`determineSpecificType`). A value without `constructor`
 * prints `[Object]` (`[Array]` for an array), not Node's `inspect(value, { depth: -1 })`
 * (ADR-0418).
 */
function invalidSignal(value: unknown): TypeError {
  const received = (): string => {
    if (value === null) return 'null';
    switch (typeof value) {
      case 'bigint':
        return `type bigint (${String(value)}n)`;
      case 'number':
        return `type number (${Object.is(value, -0) ? '-0' : String(value)})`;
      case 'boolean':
      case 'symbol':
        return `type ${typeof value} (${String(value)})`;
      case 'function':
        return `function ${value.name}`;
      case 'string': {
        const shown = value.length > 28 ? `${value.slice(0, 25)}...` : value;
        return `type string (${shown.includes("'") ? JSON.stringify(shown) : `'${shown}'`})`;
      }
      default: {
        const constructor = (value as { constructor?: { name?: unknown } }).constructor;
        if (constructor && 'name' in constructor) return `an instance of ${constructor.name}`;
        return Array.isArray(value) ? '[Array]' : '[Object]';
      }
    }
  };
  return Object.assign(
    new TypeError(
      `The "options.signal" property must be an instance of AbortSignal. Received ${received()}`,
    ),
    { code: 'ERR_INVALID_ARG_TYPE' },
  );
}

/** WebIDL brand check: true for a real `AbortSignal` of any realm, never calls the value's own code. */
function isAbortSignal(value: object): boolean {
  const aborted =
    typeof AbortSignal === 'function'
      ? Object.getOwnPropertyDescriptor(AbortSignal.prototype, 'aborted')?.get
      : undefined;
  if (aborted === undefined) return false;
  try {
    aborted.call(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * `start()` raced against `signal`: aborted → Node's `AbortError`, before `start` runs, at the
 * abort, or (abort event unseen) when the op settles; an aborted call never resolves. The
 * started op settles unobserved; its outcome never reaches the caller (ADR-0418).
 */
export function untilAborted<T>(signal: unknown, start: () => Promise<T>): Promise<T> {
  if (signal === undefined) return start();
  // Every read of `signal` runs here: a throw from a signal-shaped value rejects the caller.
  return new Promise<T>((resolve, reject) => {
    // Node's `validateAbortSignal`.
    if (signal === null || typeof signal !== 'object' || !('aborted' in signal))
      throw invalidSignal(signal);
    const abortable = signal as AbortSignal;
    const abort = () => reject(abortedBy(abortable));
    if (abortable.aborted) return abort();
    // Only a real `AbortSignal`, of any realm, is subscribed (a plain listener: `AbortSignal.any`
    // is above the Chrome 108 floor, ADR-0469). One an earlier listener's
    // `stopImmediatePropagation()` hides, or a signal-shaped value (never called, as Node's fs),
    // leaves the settle-time read below, Node's polled `aborted`.
    const subscribed = isAbortSignal(abortable);
    if (subscribed) abortable.addEventListener('abort', abort, { once: true });
    const settled =
      <V>(then: (value: V) => void) =>
      (value: V) => {
        try {
          if (subscribed) abortable.removeEventListener('abort', abort);
          if (abortable.aborted) abort();
          else then(value);
        } catch (error) {
          reject(error);
        }
      };
    let operation: Promise<T>;
    try {
      operation = start();
    } catch (error) {
      if (subscribed) abortable.removeEventListener('abort', abort);
      throw error;
    }
    operation.then(settled(resolve), settled(reject));
  });
}

export function deserializeRuntimeError(
  error: SerializedRuntimeError,
): Error & SerializedRuntimeError {
  const result = new Error(error.message);
  return Object.assign(result, error);
}

/** The page's `stop` (ADR-0697): its guest dies in place before the final flush; busy in a resident's
 * launch; beside a project command only a liveness answer (the command is neither waited for nor killed). */
export function requestStop(answer: Promise<FsResult>): Promise<void> {
  return answer.then((result) => {
    if (!result.ok) throw deserializeRuntimeError(result.error);
  });
}

export interface OwnerEnding extends Pick<RuntimeFs, 'flush'> {
  /** `within`: how long its program may run on to finish the fs calls it began. */
  stopGuest(within: number): Promise<void>;
  /** Once the Worker ended itself: whether all it held is on disk. */
  readonly ended: Promise<boolean>;
}

/** One typed client for raw and project-scoped transports. */
export function createRuntimeFs(
  request: (operation: FsOperation, signal: AbortSignal | undefined) => Promise<FsResult>,
): RuntimeFs {
  async function value(operation: FsOperation, signal: unknown) {
    // `signal` passed untilAborted's check: a transport that waits before sending reads it there.
    const result = await untilAborted(signal, () =>
      request(operation, signal as AbortSignal | undefined),
    );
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
    options?: (RuntimeFsOptions & { readonly encoding?: null | undefined }) | null,
  ): Promise<Uint8Array>;
  async function readFile(
    path: string,
    options?: FsReadEncoding | RuntimeFsOptions | null,
  ): Promise<string | Uint8Array> {
    const [rest, signal] = splitSignal(options);
    // No encoding (`{ signal }`, `null`, `{ encoding: null }`) reads bytes, as Node.
    const given =
      typeof rest === 'object' && rest !== null ? (rest as { encoding?: unknown }).encoding : rest;
    const encoding = given == null ? undefined : (rest as FsReadEncoding);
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
