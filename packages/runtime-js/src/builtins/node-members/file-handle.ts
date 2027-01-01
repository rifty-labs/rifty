/**
 * `fs.promises.open`'s `FileHandle`, in `node-members.js` over what `../fs-filehandle.ts` gives it: Node v24.16.0 `lib/internal/fs/promises.js`'s class, by hand over the
 * realm's fd table (each operation the fd member's Sync form in its own I/O turn). Kept as Node's: the refs that
 * hold a close until running operations end, `fsCall`'s `EBADF 'file closed'`, `'close'` emitted by `close()`,
 * a handle left unclosed closed at garbage collection with Node's two warnings, streams made through
 * `fs.ReadStream`/`fs.WriteStream` (whatever classes the realm's `fs` has).
 */
import type * as io from '@riftydev/io';
import type * as nodeReceived from '../../internal/node-received.ts';
import type * as buffer from '../buffer.ts';
import type { Buffer, Encoding } from '../buffer.ts';
import type * as events from '../events.ts';
import type * as fsArguments from '../fs-arguments.ts';
import type * as fsFdIo from '../fs-fd-io.ts';
import type * as fsFdSync from '../fs-fd-sync.ts';
import type { kRef, kRefs, kUnref } from '../fs-filehandle.ts';
import type * as fsIoTurn from '../fs-io-turn.ts';
import type * as fsModes from '../fs-modes.ts';
import type * as fsReadArguments from '../fs-read-arguments.ts';
import type * as fsSignal from '../fs-signal.ts';
import type { Stats } from '../fs-stats.ts';
import type * as fsTimes from '../fs-times.ts';
import type * as processUmask from '../process-umask.ts';
import type * as viewBytes from '../view-bytes.ts';

type StreamClass = new (path: undefined, options: object) => unknown;

export interface StreamClasses {
  ReadStream: StreamClass;
  WriteStream: StreamClass;
}

export interface FileHandleBindings {
  readonly kRef: typeof kRef;
  readonly kUnref: typeof kUnref;
  readonly kRefs: typeof kRefs;
  /** Taken before a program's globals. */
  readonly FinalizationRegistry: typeof globalThis.FinalizationRegistry;
  readonly Uint8Array: typeof globalThis.Uint8Array;
  readonly NotImplementedError: typeof io.NotImplementedError;
  readonly loadBuiltin: typeof io.loadBuiltin;
  readonly markTransferMode: typeof io.markTransferMode;
  readonly normalizeEncoding: typeof io.normalizeEncoding;
  readonly primordials: typeof io.primordials;
  readonly readLinesInterface: typeof io.readLinesInterface;
  readonly unknownEncodingError: typeof io.unknownEncodingError;
  readonly unpooledConcat: typeof io.unpooledConcat;
  readonly unpooledCopy: typeof io.unpooledCopy;
  readonly unpooledFromString: typeof io.unpooledFromString;
  readonly invalidArgType: typeof nodeReceived.invalidArgType;
  readonly Buffer: typeof buffer.Buffer;
  readonly EventEmitter: typeof events.EventEmitter;
  readonly getOptions: typeof fsArguments.getOptions;
  readonly isCustomIterable: typeof fsArguments.isCustomIterable;
  readonly notBytes: typeof fsArguments.notBytes;
  readonly validateBoolean: typeof fsArguments.validateBoolean;
  readonly validatedInteger: typeof fsArguments.validatedInteger;
  readonly fdatasync: typeof fsFdIo.fdatasync;
  readonly fsync: typeof fsFdIo.fsync;
  readonly heldAtCall: typeof fsFdIo.heldAtCall;
  readonly heldViews: typeof fsFdIo.heldViews;
  readonly readViewsSync: typeof fsFdIo.readViewsSync;
  readonly viewsOf: typeof fsFdIo.viewsOf;
  readonly writeViewsSync: typeof fsFdIo.writeViewsSync;
  readonly closeSync: typeof fsFdSync.closeSync;
  readonly fstatSync: typeof fsFdSync.fstatSync;
  readonly ftruncateSync: typeof fsFdSync.ftruncateSync;
  readonly futimesAt: typeof fsFdSync.futimesAt;
  readonly readSync: typeof fsFdSync.readSync;
  readonly writeSync: typeof fsFdSync.writeSync;
  readonly ioTurn: typeof fsIoTurn.ioTurn;
  readonly fchmodSync: typeof fsModes.fchmodSync;
  readonly checkReadArguments: typeof fsReadArguments.checkReadArguments;
  readonly checkedSliceBounds: typeof fsReadArguments.checkedSliceBounds;
  readonly abortErrorOf: typeof fsSignal.abortErrorOf;
  readonly utimesArgs: typeof fsTimes.utimesArgs;
  readonly parseFileMode: typeof processUmask.parseFileMode;
  readonly bytesOf: typeof viewBytes.bytesOf;
  readonly isView: typeof viewBytes.isView;
  readonly jsViewBytes: typeof viewBytes.jsViewBytes;
}

interface ReadResult {
  readonly bytesRead: number;
  readonly buffer: ArrayBufferView;
}
interface WriteResult {
  readonly bytesWritten: number;
  readonly buffer: unknown;
}

export interface FileHandle extends InstanceType<typeof events.EventEmitter> {
  readonly fd: number;
  getAsyncId(): never;
  appendFile(data: unknown, options?: unknown): Promise<void>;
  chmod(mode: unknown): Promise<void>;
  chown(uid: unknown, gid: unknown): Promise<void>;
  datasync(): Promise<void>;
  sync(): Promise<void>;
  read(
    buffer?: unknown,
    offset?: unknown,
    length?: unknown,
    position?: unknown,
  ): Promise<ReadResult>;
  readv(buffers: unknown, position?: unknown): Promise<{ bytesRead: number }>;
  readFile(options?: unknown): Promise<Uint8Array | string>;
  readLines(options?: unknown): unknown;
  stat(options?: unknown): Promise<Stats>;
  truncate(len?: unknown): Promise<void>;
  utimes(atime: unknown, mtime: unknown): Promise<void>;
  write(
    buffer: unknown,
    offset?: unknown,
    length?: unknown,
    position?: unknown,
  ): Promise<WriteResult>;
  writev(buffers: unknown, position?: unknown): Promise<{ bytesWritten: number }>;
  writeFile(data: unknown, options?: unknown): Promise<void>;
  close(): Promise<void>;
  readableWebStream(): never;
  createReadStream(options?: object): unknown;
  createWriteStream(options?: object): unknown;
}

export type InProcess = <T>(run: () => T) => T;

export interface FileHandles {
  /** `inProcess`: runs a request as the process that opened it (a same-realm child's, whenever asked). */
  readonly FileHandle: new (
    fd: number,
    streams?: StreamClasses,
    inProcess?: InProcess,
  ) => FileHandle;
  /** `fs.promises.readFile(handle)` and its two writers: no `fsCall`. */
  readFile(handle: FileHandle, options?: unknown): Promise<Uint8Array | string>;
  writeFile(handle: FileHandle, data: unknown, options?: unknown): Promise<void>;
  /** Node's `writeFileHandle`: `signal` and `encoding` as given, checked by no one. */
  writeFileHandle(
    handle: FileHandle,
    data: ArrayBufferView | AsyncIterable<unknown>,
    signal: unknown,
    encoding: unknown,
  ): Promise<void>;
  /** Strictly side-effect-free (`#fd in value`), for `structuredClone` (ADR-0598). */
  isBrand(value: unknown): boolean;
  /** Never invokes a getter on `[kRefs]`. */
  isUnmodifiedIdleOpen(value: unknown): boolean;
  /**
   * Node's default `FileHandle.prototype[kTransfer]`: checks `#closePromise` / `this[kRefs] > 1`, writes
   * `this[kRefs] = 0` (an open handle's writable ref is left: the declared ceiling throws), then the caller's.
   */
  runDefaultTransfer(
    value: unknown,
    onInUse: () => never,
    onClosed: () => never,
    onOpen: () => never,
  ): never;
}

export function createFileHandles(bindings: FileHandleBindings): FileHandles {
  const {
    FinalizationRegistry,
    Uint8Array,
    NotImplementedError,
    loadBuiltin,
    markTransferMode,
    normalizeEncoding,
    primordials,
    unknownEncodingError,
    unpooledConcat,
    unpooledCopy,
    unpooledFromString,
    invalidArgType,
    Buffer,
    EventEmitter,
    getOptions,
    isCustomIterable,
    notBytes,
    validateBoolean,
    validatedInteger,
    fdatasync,
    fsync,
    heldAtCall,
    heldViews,
    readViewsSync,
    viewsOf,
    writeViewsSync,
    closeSync,
    fstatSync,
    ftruncateSync,
    futimesAt,
    readSync,
    writeSync,
    ioTurn,
    fchmodSync,
    checkReadArguments,
    checkedSliceBounds,
    abortErrorOf,
    utimesArgs,
    parseFileMode,
    bytesOf,
    isView,
    jsViewBytes,
  } = bindings;
  const kRef: typeof bindings.kRef = bindings.kRef;
  const kUnref: typeof bindings.kUnref = bindings.kUnref;

  const { ObjectDefineProperty, ObjectGetOwnPropertyDescriptor: gopd } = primordials;
  const hasOwn = primordials.ObjectHasOwn as typeof Object.hasOwn;
  /** Node's `kReadFileBufferLength` / `kWriteFileMaxChunkSize`; `kReadFileUnknownBufferLength`. */
  const CHUNK = 512 * 1024;
  const UNKNOWN_CHUNK = 64 * 1024;
  const kRefs: typeof bindings.kRefs = bindings.kRefs;
  /** A plain `symbol`: the published d.ts stays ES2022 (`published-dts.test.ts`). */
  const asyncDispose: symbol = primordials.SymbolAsyncDispose;

  interface Process {
    emitWarning(message: string, type?: string, code?: string): void;
  }
  let deprecationEmitted = false;

  /** A handle garbage-collected open: Node's `FileHandle` destructor closes its fd and warns. */
  const unclosed = new FinalizationRegistry<number>((fd) => {
    try {
      closeSync(fd);
    } catch {
      return; // already closed by its number
    }
    const process = loadBuiltin('process') as unknown as Process;
    process.emitWarning(`Closing file descriptor ${fd} on garbage collection`);
    if (deprecationEmitted) return;
    deprecationEmitted = true;
    process.emitWarning(
      'Closing a FileHandle object on garbage collection is deprecated. Please close FileHandle objects explicitly using FileHandle.prototype.close(). In the future, an error will be thrown if a file descriptor is closed during garbage collection.',
      'DeprecationWarning',
      'DEP0137',
    );
  });

  type Op<A extends unknown[], R> = (handle: FileHandle, ...args: A) => Promise<R>;

  /** Node's `fsCall`: a closed handle is `EBADF 'file closed'` named by the operation; a running one holds a ref. */
  async function fsCall<A extends unknown[], R>(
    fn: Op<A, R>,
    handle: FileHandle,
    ...args: A
  ): Promise<R> {
    if (handle.fd === -1) {
      throw Object.assign(new Error('file closed'), { code: 'EBADF', syscall: fn.name });
    }
    try {
      handle[kRef]();
      return await fn(handle, ...args);
    } finally {
      handle[kUnref]();
    }
  }

  const direct: InProcess = (run) => run();
  let inProcessOf: (handle: FileHandle) => InProcess = () => direct;
  /** A handle's request, as its opener's: its loop waits for it, after an await too (B04). */
  const turn = <T>(handle: FileHandle, operation: () => T): Promise<T> =>
    inProcessOf(handle)(() => ioTurn(operation));

  let checkFileHandleBrand: (value: unknown) => boolean = () => false;
  let checkUnmodifiedIdleOpenFileHandle: (value: unknown) => boolean = () => false;
  let runFileHandleDefaultTransfer: (
    value: unknown,
    onInUse: () => never,
    onClosed: () => never,
    onOpen: () => never,
  ) => never = (_v, _inUse, onClosed) => onClosed();
  class FileHandle extends EventEmitter {
    #fd: number;
    readonly #streams: StreamClasses | undefined;
    readonly #inProcess: InProcess;
    [kRefs] = 1;
    #closePromise: Promise<void> | null | undefined = null;
    #closeResolve: (() => void) | undefined;
    #closeReject: ((error: unknown) => void) | undefined;
    static {
      inProcessOf = (handle) => handle.#inProcess;
      checkFileHandleBrand = (value: unknown): boolean =>
        typeof value === 'object' && value !== null && #fd in value;
      checkUnmodifiedIdleOpenFileHandle = (value: unknown): boolean => {
        if (typeof value !== 'object' || value === null || !(#fd in value)) return false;
        const handle = value as FileHandle;
        if (handle.#fd === -1 || handle.#closePromise != null) return false;
        const desc = gopd(handle, kRefs);
        return (
          desc !== undefined && hasOwn(desc, 'value') && desc.writable === true && desc.value === 1
        );
      };
      runFileHandleDefaultTransfer = (value, onInUse, onClosed, onOpen): never => {
        if (typeof value !== 'object' || value === null || !(#fd in value)) return onClosed();
        const handle = value as FileHandle;
        if (handle.#closePromise != null || handle[kRefs] > 1) return onInUse();
        if (handle.#fd === -1) {
          handle[kRefs] = 0;
          return onClosed();
        }
        const desc = gopd(handle, kRefs);
        if (desc === undefined || !hasOwn(desc, 'value') || !desc.writable) handle[kRefs] = 0;
        return onOpen();
      };
    }

    constructor(fd: number, streams: StreamClasses | undefined = undefined, inProcess = direct) {
      super();
      this.#streams = streams;
      this.#inProcess = inProcess;
      this.#fd = fd;
      unclosed.register(this, fd, this);
      // Node's `FileHandle` is transferable, not cloneable (read by the isolate guest's structuredClone).
      markTransferMode(this, false, true);
    }

    // TODO(backlog: runtime-js/fs-filehandle-named-gaps)
    getAsyncId(): never {
      throw new NotImplementedError(
        'fs.FileHandle.getAsyncId',
        'rifty has no async_hooks resources',
      );
    }
    get fd(): number {
      return this.#fd;
    }
    appendFile(data: unknown, options?: unknown): Promise<void> {
      return fsCall(writeFile, this, data, options);
    }
    chmod(mode: unknown): Promise<void> {
      return fsCall(fchmod, this, mode);
    }
    chown(uid: unknown, gid: unknown): Promise<void> {
      return fsCall(fchown, this, uid, gid);
    }
    datasync(): Promise<void> {
      return fsCall(fdatasyncOp, this);
    }
    sync(): Promise<void> {
      return fsCall(fsyncOp, this);
    }
    read(buffer?: unknown, offset?: unknown, length?: unknown, position?: unknown) {
      return fsCall(read, this, buffer, offset, length, position);
    }
    readv(buffers: unknown, position?: unknown) {
      return fsCall(readv, this, buffers, position);
    }
    readFile(options?: unknown): Promise<Uint8Array | string> {
      return fsCall(readFile, this, options);
    }
    readLines(options?: unknown): unknown {
      // Node's: `internal/readline/interface`'s Interface, not the public readline one. The readline
      // group's, or its absence's refusal; a realm with neither: by name.
      const { readLinesInterface } = bindings;
      if (readLinesInterface === undefined) throw new NotImplementedError('FileHandle.readLines');
      const Interface = readLinesInterface();
      return new Interface({
        input: this.createReadStream(options as object | undefined),
        crlfDelay: Number.POSITIVE_INFINITY,
      });
    }
    stat(options?: unknown): Promise<Stats> {
      return fsCall(fstat, this, options);
    }
    truncate(len: unknown = 0): Promise<void> {
      return fsCall(ftruncate, this, len);
    }
    utimes(atime: unknown, mtime: unknown): Promise<void> {
      return fsCall(futimes, this, atime, mtime);
    }
    write(buffer: unknown, offset?: unknown, length?: unknown, position?: unknown) {
      return fsCall(write, this, buffer, offset, length, position);
    }
    writev(buffers: unknown, position?: unknown) {
      return fsCall(writev, this, buffers, position);
    }
    writeFile(data: unknown, options?: unknown): Promise<void> {
      return fsCall(writeFile, this, data, options);
    }

    close = (): Promise<void> => {
      if (this.#fd === -1) return Promise.resolve();
      if (this.#closePromise) return this.#closePromise;
      this[kRefs]--;
      if (this[kRefs] === 0) {
        const fd = this.#fd;
        this.#fd = -1;
        unclosed.unregister(this);
        this.#closePromise = turn(this, () => closeSync(fd)).finally(() => {
          this.#closePromise = undefined;
        });
      } else {
        this.#closePromise = new Promise<void>((resolve, reject) => {
          this.#closeResolve = resolve;
          this.#closeReject = reject;
        }).finally(() => {
          this.#closePromise = undefined;
          this.#closeReject = undefined;
          this.#closeResolve = undefined;
        });
      }
      this.emit('close');
      return this.#closePromise;
    };

    async [asyncDispose](): Promise<void> {
      await this.close();
    }

    // TODO(backlog: runtime-js/fs-filehandle-named-gaps)
    readableWebStream(): never {
      throw new NotImplementedError('fs.FileHandle.readableWebStream');
    }
    createReadStream(options?: object): unknown {
      const { ReadStream } = this.#streams ?? (loadBuiltin('fs') as unknown as StreamClasses);
      return new ReadStream(undefined, { ...options, fd: this });
    }
    createWriteStream(options?: object): unknown {
      const { WriteStream } = this.#streams ?? (loadBuiltin('fs') as unknown as StreamClasses);
      return new WriteStream(undefined, { ...options, fd: this });
    }

    [kRef](): void {
      this[kRefs]++;
    }
    [kUnref](): void {
      this[kRefs]--;
      if (this[kRefs] === 0) {
        const fd = this.#fd;
        this.#fd = -1;
        unclosed.unregister(this);
        turn(this, () => closeSync(fd)).then(this.#closeResolve, this.#closeReject);
      }
    }
  }
  /**
   * Every member below takes its arguments at the call, as Node's: the fd, a view's memory (`heldAtCall`), a
   * buffer list, an options object's fields, times; checked there (a throw rejects), the I/O in its turn.
   */
  async function read(
    handle: FileHandle,
    bufferOrParams?: unknown,
    offsetArg?: unknown,
    lengthArg?: unknown,
    positionArg?: unknown,
  ) {
    let buffer = bufferOrParams as ArrayBufferView;
    let offset = offsetArg;
    let length = lengthArg;
    let position = positionArg;
    if (!isView(buffer)) {
      // fh.read(params)
      // Node's `validateObject(…, kValidateObjectAllowNullable)`.
      if (bufferOrParams != null && typeof bufferOrParams !== 'object')
        throw invalidArgType('"options" argument', 'of type object', bufferOrParams);
      const params = (bufferOrParams ?? {}) as Record<string, unknown>;
      buffer = (params.buffer ?? Buffer.alloc(16384)) as ArrayBufferView;
      offset = params.offset ?? 0;
      length = params.length ?? buffer.byteLength - (offset as number);
      position = params.position ?? null;
      if (!isView(buffer))
        throw invalidArgType(
          '"buffer" argument',
          'an instance of Buffer, TypedArray, or DataView',
          buffer,
        );
    }
    if (offset !== null && typeof offset === 'object') {
      // fh.read(buffer, options)
      const o = offset as Record<string, unknown>;
      offset = o.offset ?? 0;
      length = o.length ?? buffer.byteLength - (offset as number);
      position = o.position ?? null;
    }
    const from = (offset ?? 0) as number;
    const count = (length ?? buffer.byteLength - from) as number;
    const at = (position ?? null) as number | null;
    const fd = handle.fd;
    // A zero-length read touches no memory (a detached buffer included).
    const view = count === 0 ? new Uint8Array(0) : jsViewBytes(buffer);
    checkReadArguments(view, from, count, at);
    if (count === 0) return { __proto__: null, bytesRead: 0, buffer } as unknown as ReadResult;
    const bytes = heldAtCall(view, from, count, 'fs.FileHandle.read');
    const bytesRead = await turn(handle, () => readSync(fd, bytes(), 0, count, at));
    return { __proto__: null, bytesRead, buffer } as unknown as ReadResult;
  }

  /** Node's `readv`/`writev`: the list and the fd taken at the call (its binding's moment). */
  async function readv(handle: FileHandle, buffers: unknown, position?: unknown) {
    const fd = handle.fd;
    const views = heldViews(viewsOf(buffers), 'fs.FileHandle.readv');
    const bytesRead = await turn(handle, () => readViewsSync(fd, views(), position));
    return { __proto__: null, bytesRead, buffers } as unknown as { bytesRead: number };
  }

  async function write(
    handle: FileHandle,
    buffer: unknown,
    offsetOrOptions?: unknown,
    lengthArg?: unknown,
    positionArg?: unknown,
  ) {
    if ((buffer as { byteLength?: number } | null)?.byteLength === 0)
      return { __proto__: null, bytesWritten: 0, buffer } as unknown as WriteResult;
    const fd = handle.fd;
    let bytesWritten: number;
    if (isView(buffer)) {
      let offset = offsetOrOptions;
      let length = lengthArg;
      let position = positionArg;
      if (typeof offset === 'object') {
        const o = (offsetOrOptions ?? {}) as Record<string, unknown>;
        offset = o.offset ?? 0;
        length = o.length ?? buffer.byteLength - (offset as number);
        position = o.position ?? null;
      }
      const from = (offset ?? 0) as number;
      const count = typeof length === 'number' ? length : buffer.byteLength - from;
      const at = typeof position === 'number' ? position : null;
      const view = jsViewBytes(buffer);
      checkedSliceBounds(view, from, count);
      const bytes = heldAtCall(view, from, count, 'fs.FileHandle.write');
      bytesWritten = await turn(handle, () => writeSync(fd, bytes(), 0, count, at));
    } else {
      if (typeof buffer !== 'string') throw notBytes('buffer', buffer);
      // fh.write(string, position, encoding): encoded at the call, natively (`binding.writeString`: no pool).
      const at = (offsetOrOptions ?? null) as number | null;
      const bytes = unpooledFromString(buffer, (lengthArg ?? 'utf8') as Encoding);
      bytesWritten = await turn(handle, () => writeSync(fd, bytes, 0, bytes.byteLength, at));
    }
    return { __proto__: null, bytesWritten, buffer } as unknown as WriteResult;
  }

  async function writev(handle: FileHandle, buffers: unknown, position?: unknown) {
    const fd = handle.fd;
    const list = viewsOf(buffers);
    if (list.length === 0)
      return { __proto__: null, bytesWritten: 0, buffers } as unknown as { bytesWritten: number };
    const views = heldViews(list, 'fs.FileHandle.writev');
    const bytesWritten = await turn(handle, () => writeViewsSync(fd, views(), position));
    return { __proto__: null, bytesWritten, buffers } as unknown as { bytesWritten: number };
  }

  async function fstat(handle: FileHandle, options?: unknown): Promise<Stats> {
    const { bigint } = (options ?? { bigint: false }) as { bigint?: boolean };
    const fd = handle.fd;
    return turn(handle, () => fstatSync(fd, { bigint }) as Stats);
  }

  async function ftruncate(handle: FileHandle, len: unknown = 0): Promise<void> {
    const size = Math.max(0, validatedInteger(len, 'len'));
    const fd = handle.fd;
    return turn(handle, () => ftruncateSync(fd, size));
  }

  async function futimes(handle: FileHandle, atime: unknown, mtime: unknown): Promise<void> {
    const times = utimesArgs(atime as number, mtime as number);
    const fd = handle.fd;
    return turn(handle, () => futimesAt(fd, times));
  }

  const callbackPromise = (call: (cb: (error: unknown) => void) => void): Promise<void> =>
    new Promise<void>((resolve, reject) => call((error) => (error ? reject(error) : resolve())));
  async function fsyncOp(handle: FileHandle): Promise<void> {
    return callbackPromise((cb) => inProcessOf(handle)(() => fsync(handle.fd, cb)));
  }
  ObjectDefineProperty(fsyncOp, 'name', { __proto__: null, value: 'fsync' } as PropertyDescriptor);
  async function fdatasyncOp(handle: FileHandle): Promise<void> {
    return callbackPromise((cb) => inProcessOf(handle)(() => fdatasync(handle.fd, cb)));
  }
  ObjectDefineProperty(fdatasyncOp, 'name', {
    __proto__: null,
    value: 'fdatasync',
  } as PropertyDescriptor);

  async function fchmod(handle: FileHandle, mode: unknown): Promise<void> {
    const fd = handle.fd;
    const bits = parseFileMode(mode, 'mode');
    return turn(handle, () => fchmodSync(fd, bits));
  }
  async function fchown(_handle: FileHandle, _uid: unknown, _gid: unknown): Promise<void> {
    throw new NotImplementedError('fs.FileHandle.chown', 'only path-based chown is supported');
  }

  /**
   * Node's `readFileHandle`: `signal`/`encoding` read at the call, the encoding refused first; `fstat`, then
   * reads in turns, the signal checked before each, `handle.fd` read at each (a close begun meanwhile: -1).
   * Its lengths: a file's size in ≤ `CHUNK` reads, stopping there; with an encoding (or no size) reads of
   * min(size, `CHUNK`) (`UNKNOWN_CHUNK`), stopping at a short read or at the size.
   */
  async function readFile(handle: FileHandle, options?: unknown): Promise<Uint8Array | string> {
    const o = getOptions(options, { flag: 'r' }) as {
      encoding?: Encoding | null;
      signal?: unknown;
    };
    const { signal, encoding } = o;
    if (encoding && normalizeEncoding(encoding) === undefined) throw unknownEncodingError(encoding);
    const stop = (): void => {
      const error = abortErrorOf(signal);
      if (error) throw error;
    };
    stop();
    const statFd = handle.fd;
    const st = await turn(handle, () => fstatSync(statFd) as Stats);
    stop();
    const size = st.isFile() ? st.size : 0;
    let length = (encoding ? Math.min(size, CHUNK) : size) || UNKNOWN_CHUNK;
    // Node's stores: `Buffer.allocUnsafeSlow` (never the pool), read into at the total so far (a known size),
    // else a fresh one per read (no size) or the same one decoded per read (an encoding).
    const noSize = size === 0;
    let buffer: Buffer = Buffer.allocUnsafeSlow(length);
    let offset = 0;
    const parts: Uint8Array[] = [];
    const chunked = length > CHUNK;
    let total = 0;
    for (;;) {
      stop();
      if (chunked) length = Math.min(size - total, CHUNK);
      const fd = handle.fd;
      const into = buffer;
      const at = offset;
      const want = length;
      const n = await turn(handle, () => readSync(fd, into, at, want, null));
      total += n;
      if (n === 0 || total === size || (n !== buffer.length && !chunked && !noSize)) {
        const single = n === total;
        const kept = chunked ? total : n;
        if (kept !== buffer.length) buffer = buffer.subarray(0, kept) as Buffer;
        if (single) return encoding ? buffer.toString(encoding) : buffer;
        parts.push(buffer);
        if (!encoding) return noSize ? Buffer.concat(parts, total) : buffer;
        // Node: its `StringDecoder`'s writes and end over the reads: no pool.
        return unpooledConcat(parts).toString(encoding);
      }
      const got = n !== buffer.length ? buffer.subarray(0, n) : buffer;
      if (encoding) parts.push(unpooledCopy(got));
      else if (!noSize) offset = total;
      else {
        parts.push(got);
        buffer = Buffer.allocUnsafeSlow(UNKNOWN_CHUNK);
      }
    }
  }

  /** Node's `writeFile` given a `FileHandle`: all of `data` from the handle's offset, no truncation. */
  async function writeFile(handle: FileHandle, input: unknown, options?: unknown): Promise<void> {
    let data = input;
    const o = getOptions(options, { encoding: 'utf8', mode: 0o666, flag: 'w', flush: false }) as {
      encoding?: Encoding;
      flush?: unknown;
      signal?: unknown;
    };
    validateBoolean(o.flush ?? false, 'options.flush');
    const { signal, encoding } = o; // read at the call, as Node's `writeFileHandle` arguments
    if (!isView(data) && !isCustomIterable(data)) {
      if (typeof data !== 'string') throw notBytes('data', data);
      data = Buffer.from(data, encoding || 'utf8');
    }
    return writeFileHandle(
      handle,
      data as ArrayBufferView | AsyncIterable<unknown>,
      signal,
      encoding,
    );
  }

  async function writeFileHandle(
    handle: FileHandle,
    data: ArrayBufferView | AsyncIterable<unknown>,
    signal: unknown,
    encoding: unknown,
  ): Promise<void> {
    const stop = (): void => {
      const error = abortErrorOf(signal);
      if (error) throw error;
    };
    stop();
    // Node's `writeFileHandle`: a view is read through its fields and checks the signal before each write, an
    // iterable's item is its memory and checks after each; `handle.fd` read at each write.
    const writeAll = async (view: ArrayBufferView, checkBefore: boolean): Promise<void> => {
      const all = checkBefore ? jsViewBytes(view) : bytesOf(view, 0, view.byteLength);
      const size = all.byteLength;
      if (size === 0) return;
      const whole = heldAtCall(all, 0, size, 'fs.FileHandle.writeFile');
      let done = 0;
      while (done < size) {
        if (checkBefore) stop();
        const from = done;
        const want = Math.min(CHUNK, size - done);
        const fd = handle.fd;
        done += await turn(handle, () => writeSync(fd, whole(), from, want, null));
        if (!checkBefore) stop();
      }
    };
    if (isView(data)) {
      await writeAll(data, true); // not returned: Node's loop is in this function (its settling microtask)
      return;
    }
    for await (const item of data as AsyncIterable<unknown>) {
      stop();
      const bytes = isView(item)
        ? item
        : Buffer.from(item as string, (encoding || 'utf8') as Encoding);
      if (bytes.byteLength > 0) await writeAll(bytes, false); // none: no await, as Node's loop
    }
  }

  return {
    FileHandle,
    readFile: readFile as FileHandles['readFile'],
    writeFile: writeFile as FileHandles['writeFile'],
    writeFileHandle,
    isBrand: checkFileHandleBrand,
    isUnmodifiedIdleOpen: checkUnmodifiedIdleOpenFileHandle,
    runDefaultTransfer: runFileHandleDefaultTransfer,
  };
}
