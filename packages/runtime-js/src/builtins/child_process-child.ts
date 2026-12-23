/** The `ChildProcess` object `spawn` returns, and the one for a spawn that never ran. */

import {
  EventEmitter,
  NotImplementedError,
  type Readable,
  type Writable,
  bindChildPipeCallback,
  deferTask,
  deferTick,
  retireEventEmitterListeners,
} from '@riftydev/io';
import type { ProcessHandle } from '@riftydev/kernel';
import { referenceChildPipe } from '../internal/child-pipe-reference.ts';
import {
  type NodeIpcChannel,
  ipcDisconnected,
  parentIpcChannel,
  sendNodeIpc,
} from '../internal/node-ipc-channel.ts';
import { NodeIpcInbox } from '../internal/node-ipc-inbox.ts';
import {
  type NodeIpcSerialization,
  decodeNodeIpcMessage,
} from '../internal/node-ipc-serialization.ts';
import { WorkerReference } from '../internal/worker-reference.ts';
import { inspect } from '../repl/inspect.ts';
import type { SameRealmParent } from './child_process-owner.ts';
import type { resolveWorkerStdio } from './child_process-worker.ts';
import { constants } from './os.ts';
import {
  readActiveNodeProcess,
  readActiveNodeProcessBootstrap,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import { readNodeProcessTerminal } from './process-lifecycle-events.ts';
import { publicNodeProcess } from './process-public.ts';
import { processStreams } from './process-streams.ts';
import { enqueueTick } from './process.ts';

const hostSetTimeout = globalThis.setTimeout.bind(globalThis);

/**
 * A process a host program started (`sh -c` running `node`) is that program's
 * child, not the caller's: only the program's own ChildProcess holds the
 * caller's loop, so its `unref()` lets the caller end (Node's sh child).
 */
export let releaseOwnerLoop: (child: ChildProcess) => void;

/** Public close can be interrupted, suppressed by disconnect or have its listeners removed. */
export let sameRealmChild: (
  child: object,
) =>
  | { receiver: SameRealmParent; handle: ProcessHandle; reported(run: () => void): void }
  | undefined;
/** A shell command has a same-realm handle too, without a logical Node receiver. */
export let retiredParentCleanup: (child: object) => ((release: () => void) => void) | undefined;

// Public construction ignores arguments. Only the runtime can supply a live handle.
export const childStart = Symbol('childStart');

export class ChildProcess extends EventEmitter {
  /** Allocated by `ProcessManager` — PID space is unified across the runtime. */
  declare readonly pid: number;
  declare readonly stdout: Readable;
  declare readonly stderr: Readable;
  declare readonly stdin: Writable;
  declare readonly stdio: readonly (Readable | Writable | null)[];
  killed = false;
  connected = false;
  declare channel?: NodeIpcChannel | null;
  declare send?: (message: unknown, ...rest: unknown[]) => boolean;
  declare disconnect?: () => void;
  private readonly handle?: ProcessHandle;
  readonly #receiver?: SameRealmParent;
  private readonly ownerProcess: unknown;
  private readonly ownerBootstrap?: ReturnType<typeof readActiveNodeProcessBootstrap>;
  readonly #reference = new WorkerReference();
  readonly #pipeReferences: WorkerReference[] = [];
  readonly #ipcReference = new WorkerReference();
  #ipcInbox?: NodeIpcInbox;
  #releaseLifetime?: () => void;
  #ipcClosedByParent = false;
  #spawned = false;
  #killing = false;
  /** Node's `exitCode`/`signalCode`: set as 'exit' is reported, not when the handle dies. */
  #status: { readonly code: number | null; readonly signal: string | null } | null = null;
  /** Bus the child's script subscribes to for parent-sent `'childMessage'`
   * events; a same-realm child answers by `'parentMessage'`. `'reported'`: its end reached the parent. */
  readonly inboundIpc: EventEmitter = new EventEmitter();

  constructor(
    ...args:
      | []
      | [
          start: typeof childStart,
          handle: ProcessHandle,
          /** The fork's IPC `serialization`; `null` without an IPC channel. */
          ipc: NodeIpcSerialization | null,
          streams: {
            readonly receiver?: SameRealmParent;
            readonly stdout: Readable;
            readonly stderr: Readable;
            readonly stdin: Writable;
            readonly expose: readonly [boolean, boolean, boolean];
            readonly slots: number;
          },
        ]
  ) {
    super();
    // Node lets an unstarted ChildProcess carry an early spawn failure (execa).
    // No pid, pipes, lifecycle events or process keeping the parent alive.
    if (args.length !== 4 || args[0] !== childStart) {
      WorkerReference.dispose(this.#reference);
      for (const key of ['spawnfile', 'exitCode', 'signalCode']) {
        Object.defineProperty(this, key, {
          value: null,
          writable: true,
          configurable: true,
          enumerable: true,
        });
      }
      return;
    }
    const [, handle, ipc, streams] = args;
    this.handle = handle;
    const receiver = streams.receiver;
    this.#receiver = receiver;
    const owner = receiver?.owner;
    const direct = (run: () => void) => run();
    const queued = receiver?.deliverQueued ?? direct;
    const inline = receiver?.deliverInline ?? direct;
    const tick = this.#tick;
    const parentEnded = () =>
      receiver?.retired() ?? readNodeProcessTerminal(this.ownerProcess) !== null;
    const release = () => {
      const cleanup = this.#releaseLifetime;
      this.#releaseLifetime = undefined;
      cleanup?.();
    };
    const publish = (event: 'exit' | 'close', code: unknown, signal: unknown) => {
      try {
        return this.emitToOwner(event, code, signal);
      } finally {
        // A listener can end the parent before public close releases the collector.
        if (parentEnded()) release();
        else if (event === 'close') this.#releaseLifetime = undefined;
      }
    };
    const pipes = [streams.stdout, streams.stderr];
    if (receiver) {
      for (const pipe of pipes) {
        bindChildPipeCallback(pipe, (run) => {
          if (!parentEnded()) return queued(run);
          release();
          // The parent can exit between kernel close and the pending EOF task.
          retireEventEmitterListeners(pipe);
          pipe.destroy();
        });
      }
      if (owner) bindChildPipeCallback(streams.stdin, queued);
    }
    this.ownerProcess = streams.receiver?.process ?? (globalThis as { process?: unknown }).process;
    this.ownerBootstrap = readActiveNodeProcessBootstrap();
    this.pid = handle.pid;
    this.stdin = (streams.expose[0] ? streams.stdin : null) as unknown as Writable;
    this.stdout = (streams.expose[1] ? streams.stdout : null) as unknown as Readable;
    this.stderr = (streams.expose[2] ? streams.stderr : null) as unknown as Readable;
    const stdio: (Readable | Writable | null)[] = [this.stdin, this.stdout, this.stderr];
    while (stdio.length < streams.slots) stdio.push(null);
    this.stdio = stdio;
    this.#reference.ref();
    for (const stream of this.stdio) {
      if (stream === null) continue;
      this.#pipeReferences.push(referenceChildPipe(stream, stream === this.stdin));
    }
    // Node: `process.nextTick(onSpawnNT)` once the process exists, ahead of its exit.
    deferTick(() => queued(() => this.#announceSpawn()));
    // Node's end: at exit stdin is destroyed; each readable pipe flows to 'end' (flushStdio,
    // read or not) and closes; 'close' follows the exit and the last pipe's close, ahead
    // of the caller's own listener on that pipe (registered here, first).
    let pending = pipes.length + 1;
    let closed: { code: unknown; signal: unknown; silent: boolean } | null = null;
    const maybeClose = (): void => {
      if (pending !== 0 || closed === null || closed.silent) return;
      const { code, signal } = closed;
      closed = { code, signal, silent: true };
      if (handle.kind === 'same-realm') {
        if (parentEnded()) release();
        else terminal(() => publish('close', code, signal), true);
      } else {
        this.emitToOwner('close', code, signal);
      }
    };
    const settle = (): void => {
      pending--;
      maybeClose();
    };
    for (const pipe of pipes) {
      pipe.once('close', settle);
    }
    const destroyStdin = streams.stdin.destroy;
    const exit = (code: unknown, signal: unknown): void => {
      // A same-realm fork already queued exit behind its spawn tick. A refused
      // tick must not synthesize spawn after disconnect.
      if (!this.#spawned && (!receiver || ipc === null)) inline(() => this.#announceSpawn());
      if (!receiver) streams.stdin.destroy();
      this.#status = { code: code as number | null, signal: signal as string | null };
      if (receiver) {
        if (parentEnded()) destroyStdin.call(streams.stdin);
        else streams.stdin.destroy();
      }
      // A throw interrupts Node's exit listener before maybeClose.
      if (publish('exit', code, signal) || !this.#receiver) settle();
    };
    // Public fork events follow accepted messages. Nested events also wait
    // for recursive termination to abort a dying ancestor.
    const terminal = (run: () => void, deferEvent = false): void => {
      const defer = deferEvent || (receiver && (owner || ipc !== null));
      // Cleanup always runs, even when the parent dies before the queued turn.
      if (receiver?.retired()) receiver.run(run);
      else if (defer) {
        deferTask(() => (receiver?.retired() ? receiver.run(run) : queued(run)), this.ownerProcess);
      } else inline(run);
    };
    // The end of the channel and the exit are loop events of their own, in this order: a same-realm
    // child ends inside the turn that sent its last messages, a killed one inside `kill()`.
    const behindChannel = (run: () => void, deferEvent = false): void => {
      const report = () => terminal(run, deferEvent);
      if (ipc === null) {
        report();
        return;
      }
      const end = () => {
        this.finishIpc();
        if (parentEnded()) report();
        else hostSetTimeout(report, 0);
      };
      if (parentEnded()) end();
      else hostSetTimeout(end, 0);
    };
    handle.on('exit', (code, signal) => {
      behindChannel(() => exit(code, signal), this.#killing);
    });
    const close = (code: unknown, signal: unknown) => {
      const ended = parentEnded();
      if (ended) {
        release();
        retireEventEmitterListeners(streams.stdout);
        retireEventEmitterListeners(streams.stderr);
      }
      // Node 24 leaves its IPC close count pending after parent disconnect (parity-pinned).
      closed = { code, signal, silent: ended || this.#ipcClosedByParent };
      for (const pipe of pipes) {
        if (!pipe._readableState.ended) pipe.push(null);
        if (!ended)
          deferTick(() => {
            if (pipe.listenerCount('readable') === 0) pipe.resume();
          });
      }
      if (ended) for (const pipe of pipes) pipe.destroy();
      maybeClose();
    };
    handle.on('close', (code, signal) => {
      behindChannel(() => {
        this.#releaseKeepalive();
        close(code, signal);
        this.inboundIpc.emit('reported');
      });
    });
    handle.on('peererror', (error) => {
      inline(() =>
        this.emitToOwner('error', error instanceof Error ? error : new Error(String(error))),
      );
    });
    if (ipc !== null) {
      this.connected = true;
      this.channel = parentIpcChannel(this.#ipcReference);
      const inbox = new NodeIpcInbox(this, tick, (message) =>
        this.emitToOwner('message', message, undefined),
      );
      this.#ipcInbox = inbox;
      this.send = (...args: unknown[]): boolean =>
        sendNodeIpc(
          {
            owner: 'child_process',
            connected: this.connected,
            serialization: ipc,
            // Its disconnect is reported as it arrives.
            peerClosed: false,
            post: (payload) => {
              if (handle.kind === 'worker') {
                // A killed one drops it: its channel is open until its end is read.
                handle.send(payload);
                return;
              }
              queueMicrotask(() =>
                this.inboundIpc.emit('childMessage', decodeNodeIpcMessage(payload, ipc)),
              );
            },
            tick: (run) => enqueueTick(() => queued(run), []),
            emitError: (error) => this.emitToOwner('error', error),
          },
          args,
        );
      this.disconnect = (): void => {
        if (!this.connected) {
          this.emit('error', ipcDisconnected());
          return;
        }
        this.#ipcClosedByParent = true;
        if (handle.kind === 'worker') handle.disconnect();
        // Behind the messages `send` accepted.
        else queueMicrotask(() => this.inboundIpc.emit('childDisconnect'));
        this.finishIpc();
      };
      const receive = (message: unknown): void => {
        inline(() => inbox.message(decodeNodeIpcMessage(message, ipc)));
      };
      handle.on('message', receive);
      this.inboundIpc.on('parentMessage', receive);
      handle.on('disconnect', () => {
        // A kill's end is read after `kill()` returned, before the pipes close.
        if (this.#killing) enqueueTick(() => this.finishIpc(), []);
        else inline(() => this.finishIpc());
      });
    }
  }

  #announceSpawn(): void {
    if (this.#spawned) return;
    this.#spawned = true;
    this.emitToOwner('spawn');
  }

  private finishIpc(): void {
    if (!this.connected) return;
    this.connected = false;
    this.channel = null;
    this.#ipcInbox?.close();
    WorkerReference.dispose(this.#ipcReference);
    this.#tick(() => this.emitToOwner('disconnect'));
  }

  /** The parent's `nextTick`. */
  readonly #tick = (run: () => void): void => {
    const deliver = this.#receiver?.deliverQueued;
    if (!deliver) enqueueTick(run, []);
    else if (readActiveNodeProcess() !== null) enqueueTick(() => deliver(run), []);
    // A bare host's throw is the host's: it must not take the other ticks with it.
    else deferTick(() => deliver(run));
  };

  private emitToOwner(event: string, ...args: unknown[]): boolean {
    if (this.#receiver) {
      if (this.#receiver.retired()) return false;
      super.emit(event, ...args);
      return true;
    }
    if (readNodeProcessTerminal(this.ownerProcess) !== null) return false;
    const realm = globalThis as { process?: unknown };
    const previous = realm.process;
    const previousBootstrap = readActiveNodeProcessBootstrap();
    realm.process = this.ownerProcess;
    setActiveNodeProcessBootstrap(
      this.ownerBootstrap?.process ?? null,
      this.ownerBootstrap?.federated ?? false,
    );
    try {
      return super.emit(event, ...args);
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        (error as { code?: unknown }).code === 'RIFTY_PROCESS_EXIT'
      ) {
        return true;
      }
      throw error;
    } finally {
      setActiveNodeProcessBootstrap(
        previousBootstrap?.process ?? null,
        previousBootstrap?.federated ?? false,
      );
      realm.process = previous;
    }
  }

  static {
    sameRealmChild = (child) => {
      if (!(#receiver in child) || !child.#receiver || !child.handle) return undefined;
      const { inboundIpc, handle } = child;
      return {
        receiver: child.#receiver,
        handle,
        reported: (run) => void inboundIpc.once('reported', run),
      };
    };
    retiredParentCleanup = (child) => {
      if (!(#receiver in child) || child.handle?.kind !== 'same-realm') return undefined;
      return (release) => {
        const previous = child.#releaseLifetime;
        child.#releaseLifetime = () => {
          previous?.();
          release();
        };
      };
    };
    // A failed spawn's stand-in holds nothing.
    releaseOwnerLoop = (child) => {
      if (#reference in child) child.#releaseKeepalive();
    };
  }

  #releaseKeepalive(): void {
    WorkerReference.dispose(this.#reference);
    for (const reference of this.#pipeReferences) WorkerReference.dispose(reference);
  }

  ref(): void {
    this.#reference.ref();
  }

  unref(): void {
    this.#reference.unref();
  }

  get exitCode(): number | null {
    return this.#status?.code ?? null;
  }
  get signalCode(): string | null {
    return this.#status?.signal ?? null;
  }
  /** Per-ADR-0019: cwd is owned by the kernel record. */
  get cwd(): string | undefined {
    return this.handle?.cwd;
  }

  spawn(): never {
    throw new NotImplementedError('child_process.ChildProcess.spawn', 'use child_process.spawn');
  }

  kill(signal = 'SIGTERM'): boolean {
    const handle = this.handle;
    if (!handle) {
      validateUnstartedSignal(signal);
      return false;
    }
    if (this.#status !== null) return false;
    this.killed = true;
    // Ended but its exit not yet reported: kill(2) on an unreaped process succeeds.
    if (handle.exitCode !== null || handle.signalCode !== null) return true;
    if (handle.kind === 'same-realm') {
      queueMicrotask(() => {
        if (signal === 'SIGUSR2' && this.inboundIpc.emit('signal', signal)) return;
        handle.kill(signal);
      });
      return true;
    }
    this.#killing = true;
    try {
      return handle.kill(signal);
    } finally {
      this.#killing = false;
    }
  }
}

// Linux Node also accepts the signal aliases missing from the guest os table.
function validateUnstartedSignal(signal: unknown): void {
  if (typeof signal === 'number' && Number.isInteger(signal) && signal >= 0 && signal <= 31) return;
  if (typeof signal === 'string') {
    const name = signal.toUpperCase();
    if (Object.hasOwn(constants.signals, name) || ['SIGIOT', 'SIGPOLL', 'SIGSTKFLT'].includes(name))
      return;
  }
  const value = typeof signal === 'string' ? signal : inspect(signal);
  throw Object.assign(new TypeError(`Unknown signal: ${value}`), { code: 'ERR_UNKNOWN_SIGNAL' });
}

/**
 * A spawn that never produces a process — a `cwd` it cannot enter, a command
 * the machine lacks — reports it asynchronously on the returned object (no
 * pid, `'error'` then `'close'` with the negative errno), never by throwing
 * and never as a process that ran: tools branch on `error.code`.
 *
 * Node's order (24.16.0, `missing-command-error`): `'error'`; each pipe flows
 * to `'end'` (flushStdio, even unread: execa's get-stream settles on it);
 * stderr closes, then stdout, whose close emits the child's `'close'`; stdin
 * closes last.
 */
export function failedSpawn(
  error: Error,
  errno: number,
  stdio: ReturnType<typeof resolveWorkerStdio> | null = null,
): ChildProcess {
  const owner = publicNodeProcess();
  const { Readable, Writable } = processStreams(owner);
  const expose = stdio?.expose ?? [false, true, true];
  const ended = (): Readable => {
    // Close both failed pipes together, in handle order, after both EOFs.
    const stream = new Readable({ read() {}, autoDestroy: false } as ConstructorParameters<
      typeof Readable
    >[0]);
    return stream;
  };
  // A pipe no process reads: a write stays pending (`false`) until stdin is destroyed.
  let pendingWrite: ((error: Error) => void) | null = null;
  const stdin = expose[0]
    ? new Writable({
        highWaterMark: 0,
        write: (_chunk, _encoding, callback) => {
          pendingWrite = callback;
        },
      })
    : null;
  const stdout = expose[1] ? ended() : null;
  const stderr = expose[2] ? ended() : null;
  const child = Object.assign(new EventEmitter(), {
    // Node leaves `pid` undefined when the process never existed.
    pid: undefined,
    stdin,
    stdout,
    stderr,
    stdio: [stdin, stdout, stderr],
    exitCode: null as number | null,
    signalCode: null,
    killed: false,
    connected: false,
    kill: () => false,
    // No handle holds the loop: Node's ref/unref of a dead handle do nothing.
    ref: () => {},
    unref: () => {},
  });
  // A `ChildProcess` as Node's (`instanceof`); its own fields shadow the live child's accessors.
  Object.setPrototypeOf(child, ChildProcess.prototype);
  const close = (): void => {
    child.emit('close', errno, null);
    stdin?.destroy();
    // The pending write meets a pipe whose reader never existed: EPIPE, as Node's.
    pendingWrite?.(
      Object.assign(new Error('write EPIPE'), { errno: -32, code: 'EPIPE', syscall: 'write' }),
    );
  };
  // Listeners registered before the caller's: the last pipe's close emits the
  // child's 'close' ahead of the caller's own listener on that pipe, as Node's.
  const pipes = [stderr, stdout].filter((stream) => stream !== null);
  let open = pipes.length;
  let flowing = pipes.length;
  for (const stream of pipes) {
    stream.once('close', () => {
      if (--open === 0) close();
    });
    stream.once('end', () => {
      // The failed process has reported its error. The handles close later.
      if (--flowing === 0)
        deferTask(() => {
          for (const pipe of pipes) pipe.destroy();
        });
    });
  }
  // The failed launch precedes the first readable tick on its pipes.
  (owner as { nextTick(run: () => void): void }).nextTick(() => {
    child.exitCode = errno;
    child.emit('error', error);
    if (pipes.length === 0) close();
    else
      for (const stream of [stdout, stderr]) {
        stream?.push(null);
        stream?.resume();
      }
  });
  return child as unknown as ChildProcess;
}
