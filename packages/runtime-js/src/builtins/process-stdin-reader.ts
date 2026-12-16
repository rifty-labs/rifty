import { deferPool, deferTask, unpooledCopy } from '@riftydev/io';
import type { KernelStdioInputReader } from '@riftydev/kernel';
import { NotImplementedError } from '@riftydev/vfs';
import { ref as refEventLoop, unref as unrefEventLoop } from '../internal/event-loop-keepalive.ts';
import { EventEmitter } from './events.ts';
import { INHERIT_STDIN, type InheritStdin, type StdinInheritor } from './process-stdin-inherit.ts';
import { STDIN_FD, type StdinFdSource } from './stdio-fd-source.ts';

export interface NodeStdin extends EventEmitter {
  readonly readableFlowing: boolean;
  isTTY: boolean;
  fd: number;
  setEncoding(encoding?: string | null): NodeStdin;
  resume(): NodeStdin;
  pause(): NodeStdin;
  read(size?: number): never;
  pipe(destination: unknown): never;
  setRawMode(enabled: boolean): never;
  [Symbol.asyncIterator](): never;
}

type StdinListener = (...args: unknown[]) => void;
const MAX_PULL = 64 * 1024;

function throwStdinGap(feature: string): never {
  throw new NotImplementedError(feature);
}

/** Runtime-owned loud boundary shared by every spec-seeded and host process. */
class NodeStdinEmitter extends EventEmitter implements NodeStdin {
  readonly #onDataListener: () => void;

  declare readonly readableFlowing: boolean;
  declare isTTY: boolean;
  declare fd: number;
  declare setEncoding: NodeStdin['setEncoding'];
  declare resume: NodeStdin['resume'];
  declare pause: NodeStdin['pause'];

  constructor(onDataListener: () => void) {
    super();
    this.#onDataListener = onDataListener;
  }

  override addListener(event: string | symbol, listener: StdinListener): this {
    if (event === 'readable') throwStdinGap('process.stdin.readable');
    const result = super.addListener(event, listener);
    if (event === 'data') this.#onDataListener();
    return result;
  }

  override prependListener(event: string | symbol, listener: StdinListener): this {
    if (event === 'readable') throwStdinGap('process.stdin.readable');
    const result = super.prependListener(event, listener);
    if (event === 'data') this.#onDataListener();
    return result;
  }

  read(): never {
    return throwStdinGap('process.stdin.read');
  }

  pipe(): never {
    return throwStdinGap('process.stdin.pipe');
  }

  setRawMode(): never {
    return throwStdinGap('process.stdin.setRawMode');
  }

  [Symbol.asyncIterator](): never {
    return throwStdinGap('process.stdin[Symbol.asyncIterator]');
  }
}
// Node's stdin is a Readable: `on === addListener`, one override for both names.
Object.defineProperty(NodeStdinEmitter.prototype, 'on', {
  configurable: true,
  writable: true,
  value: NodeStdinEmitter.prototype.addListener,
});

/**
 * Build a `process.stdin` Readable-ish EventEmitter fed by either a kernel
 * stdin MessagePort (spec child) or the host bridge (`writeProcessStdin`, REPL).
 * Returns the stdin + a `push(data)` the host source calls. Pre-listener
 * buffering + utf8 stream-decoding match Node's encoding semantics.
 */
export function makeStdinReader(
  tick: (run: () => void) => void,
  port?: MessagePort,
  isTTY = false,
  input?: KernelStdioInputReader,
  command?: { read(): Promise<Uint8Array | null> },
): {
  stdin: NodeStdin;
  push(data: string | Uint8Array): void;
  end(): void;
} {
  let encoding: string | null = null;
  const pending: Array<string | Uint8Array> = [];
  const utf8Decoder = () => new TextDecoder('utf-8', { ignoreBOM: true }); // Node keeps BOM
  let decoder = utf8Decoder();
  let flowing = false;
  let explicitlyPaused = false;
  let eofReceived = false;
  let endEmitted = false;
  let keepaliveHeld = false;
  let closed = false;
  const reads: Array<{
    length: number;
    callback: (error: Error | null, bytes?: Uint8Array) => void;
  }> = [];
  const badFd = () => Object.assign(new Error('bad file descriptor'), { code: 'EBADF' });
  // Worker children reading this stdin as an inherited fd (never holds the realm).
  const inheritors = new Set<StdinInheritor>();
  const syncKeepalive = (): void => {
    const shouldHold =
      port !== undefined && (flowing || reads.length > 0) && !eofReceived && !closed;
    if (shouldHold === keepaliveHeld) return;
    keepaliveHeld = shouldHold;
    if (shouldHold) refEventLoop();
    else unrefEventLoop();
  };
  const stdin = new NodeStdinEmitter(() => {
    if (explicitlyPaused) return;
    flowing = true;
    syncKeepalive();
    // A first read can already have bytes waiting. Deliver them behind
    // the process ticks queued before this I/O turn, including readStop.
    deferTask(() => tick(pump));
  });

  const normalize = (data: string | Uint8Array): string | Uint8Array | null => {
    if (typeof data === 'string') return data;
    if (encoding && /^utf-?8$/iu.test(encoding)) {
      const text = decoder.decode(data, { stream: true });
      return text.length === 0 ? null : text;
    }
    // Node's stdin chunk is native: never the pool.
    return unpooledCopy(data);
  };
  function take(length: number): Uint8Array {
    const chunk = pending.shift();
    if (chunk === undefined) return new Uint8Array();
    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
    const count = Math.min(length, bytes.length);
    if (count < bytes.length) pending.unshift(bytes.subarray(count));
    return new Uint8Array(bytes.subarray(0, count));
  }
  function flush(): void {
    while (reads.length > 0 && (pending.length > 0 || eofReceived)) {
      const request = reads.shift()!;
      const bytes = take(request.length);
      deferPool(() => request.callback(null, bytes));
    }
    syncKeepalive();
    while ((flowing || inheritors.size > 0) && pending.length > 0) {
      const data = pending.shift();
      if (data === undefined) continue;
      for (const inheritor of inheritors) inheritor.data(data);
      if (!flowing) continue;
      const chunk = normalize(data);
      if (chunk !== null) stdin.emit('data', chunk);
    }
    if (eofReceived && pending.length === 0) {
      for (const inheritor of inheritors) inheritor.end();
      inheritors.clear();
    }
    if (!flowing || pending.length > 0 || !eofReceived || endEmitted) return;
    if (encoding && /^utf-?8$/iu.test(encoding)) {
      const tail = decoder.decode();
      if (tail.length > 0) stdin.emit('data', tail);
    }
    endEmitted = true;
    stdin.emit('end');
  }
  // The SDK shell has an async source. Descriptor and stream reads consume
  // the same pending bytes, including the suffix of a short descriptor read.
  let pulling = false;
  async function pullCommand(source: NonNullable<typeof command>): Promise<void> {
    pulling = true;
    refEventLoop();
    try {
      const bytes = await source.read();
      if (closed) return;
      if (bytes === null) end();
      else pending.push(bytes);
    } catch (error) {
      if (closed) return;
      closed = true;
      const failure = error instanceof Error ? error : new Error(String(error));
      for (const request of reads.splice(0)) deferPool(() => request.callback(failure));
      if (flowing) stdin.emit('error', failure);
    } finally {
      pulling = false;
      unrefEventLoop();
    }
    pump();
  }
  function pump(): void {
    flush();
    if (closed || eofReceived || pulling) return;
    if (command && (flowing || inheritors.size || reads.length)) void pullCommand(command);
    if (!input) return;
    while (flowing || inheritors.size > 0 || reads.length > 0) {
      // A descriptor read must leave its tail in the shared pipe for other processes.
      const bytes = input.read(Math.min(reads[0]?.length ?? MAX_PULL, MAX_PULL), false);
      if (bytes === null) break;
      if (bytes.length === 0) {
        end();
        break;
      }
      pending.push(bytes);
      flush();
    }
  }
  const push = (data: string | Uint8Array): void => {
    if (eofReceived) return;
    pending.push(data);
    flush();
  };
  const end = (): void => {
    if (eofReceived) return;
    eofReceived = true;
    syncKeepalive();
    flush();
  };

  Object.defineProperty(stdin, 'readableFlowing', { get: () => flowing });
  Object.assign(stdin, {
    isTTY,
    fd: 0,
    setEncoding(next: string | null) {
      const requested = next ?? 'utf8';
      if (!/^utf-?8$/iu.test(requested)) {
        throw new NotImplementedError(`process.stdin.setEncoding('${requested}')`);
      }
      if (encoding === 'utf8') return stdin;
      encoding = 'utf8';
      decoder = utf8Decoder();
      return stdin;
    },
    resume() {
      explicitlyPaused = false;
      flowing = true;
      syncKeepalive();
      pump();
      return stdin;
    },
    pause() {
      explicitlyPaused = true;
      flowing = false;
      syncKeepalive();
      return stdin;
    },
  });
  const inherit: InheritStdin = (inheritor) => {
    inheritors.add(inheritor);
    deferTask(pump);
    return () => inheritors.delete(inheritor);
  };
  Object.defineProperty(stdin, INHERIT_STDIN, { value: inherit });
  const fd: StdinFdSource = {
    get closed() {
      return closed;
    },
    readSync(length) {
      if (closed) throw badFd();
      if (length === 0) return new Uint8Array();
      if (pending.length > 0) return take(length);
      if (eofReceived) return new Uint8Array();
      if (!input)
        throw new NotImplementedError(
          'fs.readSync.stdin',
          'synchronous input requires kernel pull stdin',
        );
      const bytes = input.read(Math.min(length, MAX_PULL), true);
      if (bytes === null) throw new Error('blocking stdin read returned no result');
      if (bytes.length === 0) end();
      return bytes;
    },
    read(length, callback) {
      if (closed) {
        deferPool(() => callback(badFd()));
        return;
      }
      if (length === 0) {
        deferPool(() => callback(null, new Uint8Array()));
        return;
      }
      reads.push({ length, callback });
      syncKeepalive();
      pump();
    },
    close() {
      if (closed) throw badFd();
      closed = true;
      input?.close();
      port?.close();
      pending.length = 0;
      for (const request of reads.splice(0)) deferPool(() => request.callback(badFd()));
      syncKeepalive();
    },
  };
  Object.defineProperty(stdin, STDIN_FD, { value: fd });
  if (port) {
    port.onmessage = (ev: MessageEvent): void => {
      const data = ev.data;
      if (typeof data === 'string' || data instanceof Uint8Array) push(data);
      else if (isStdinEofFrame(data)) end();
      else if (data?.kind === 'stdin:ready') pump();
    };
    port.start();
  }
  return { stdin, push, end };
}

function isStdinEofFrame(value: unknown): value is { readonly kind: 'stdin:eof' } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { readonly kind?: unknown }).kind === 'stdin:eof'
  );
}

/** The fd and inherited reader stay on the transport. The public stream owns decoding and demand. */
export function installInputStream(
  process: object,
  Duplex: typeof import('@riftydev/io').Duplex,
): void {
  const target = process as { stdin?: NodeStdin; nextTick(fn: () => void): void };
  const source = target.stdin;
  if (!source || !(STDIN_FD in source)) return;
  let subscribed = false;
  const input = new Duplex({
    writable: false,
    read() {
      if (subscribed) {
        source.resume();
        return;
      }
      subscribed = true;
      source.on('data', (chunk) => {
        if (!input.push(chunk)) source.pause();
      });
      source.once('end', () => input.push(null));
      source.once('error', (error) => input.destroy(error as Error));
    },
    destroy(error: Error | null, done: (err: Error | null) => void) {
      source.pause();
      done(error);
    },
  } as ConstructorParameters<typeof Duplex>[0]);
  stopStdinOnPause(
    input,
    target.nextTick,
    () => source.readableFlowing,
    () => source.pause(),
  );
  for (const key of [STDIN_FD, INHERIT_STDIN, 'fd', 'isTTY', 'setRawMode'] as const) {
    Object.defineProperty(input, key, {
      configurable: true,
      writable: true,
      value: Reflect.get(source, key),
    });
  }
  target.stdin = input as unknown as NodeStdin;
}

// Node checks the handle on the next tick. A queued resume or refill
// can start the transport between pause() and this check.
export function stopStdinOnPause(
  input: import('@riftydev/io').Duplex,
  tick: (run: () => void) => void,
  isReading: () => boolean,
  stop: () => void,
): void {
  input.on('pause', () => {
    tick(() => {
      const state = input._readableState;
      if (isReading() && !state.flowing) {
        state.reading = false;
        stop();
      }
    });
  });
}
