/** The `ChildProcess` object `spawn` returns, and the one for a spawn that never ran. */

import {
  EventEmitter,
  type Readable,
  SIGNALS,
  type Writable,
  bindChildPipeCallback,
  deferTask,
  deferTick,
  isSignalName,
  retireEventEmitterListeners,
  signalName,
} from '@riftydev/io';
import {
  asyncContext,
  bindFrame,
  enterTurn,
  queueMicrotask,
  runInFrame,
} from '@riftydev/io/internal';
import { type ProcessHandle, globalProcessManager } from '@riftydev/kernel';
import {
  assertGuestAlive,
  atGuestDeath,
  heardByLoop,
  isGuestDead,
} from '@riftydev/kernel/internal';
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
import type { SameRealmParent } from './child_process-owner.ts';
import { type resolveWorkerStdio, startsUnderHost } from './child_process-worker.ts';
import { enqueueTick } from './next-tick.ts';
import {
  readActiveNodeProcess,
  readActiveNodeProcessBootstrap,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import { deliverableSignal, unknownSignal } from './process-kill.ts';
import { isNodeProcessExiting } from './process-lifecycle-events.ts';
import { publicNodeProcess } from './process-public.ts';
import { processStreams } from './process-streams.ts';
import { riftyProcess } from './process.ts';
import { queueIoCompletion, queueRequestTurn } from './timers.ts';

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
const UNSTARTED = ['spawnfile', 'exitCode', 'signalCode'];

interface ChildStreams {
  readonly receiver?: SameRealmParent;
  readonly stdout: Readable;
  readonly stderr: Readable;
  readonly stdin: Writable;
  readonly expose: readonly [boolean, boolean, boolean];
  readonly slots: number;
}

export class ChildProcess extends EventEmitter {
  /** Allocated by `ProcessManager` — PID space is unified across the runtime. */
  declare pid: number;
  declare stdout: Readable;
  declare stderr: Readable;
  declare stdin: Writable;
  declare stdio: readonly (Readable | Writable | null)[];
  killed = false;
  connected = false;
  declare channel?: NodeIpcChannel | null;
  declare send?: (message: unknown, ...rest: unknown[]) => boolean;
  declare disconnect?: () => void;
  private handle?: ProcessHandle;
  #receiver?: SameRealmParent;
  private ownerProcess: unknown;
  private ownerBootstrap?: ReturnType<typeof readActiveNodeProcessBootstrap>;
  /** Its events run in the async context it was started in. */
  readonly #frame = asyncContext.c;
  #reference?: WorkerReference;
  readonly #pipeReferences: WorkerReference[] = [];
  #ipcReference?: WorkerReference;
  /** A host program's (a sh's), which is not this process's own code: it goes on when that is dead. */
  #hosted = false;
  #ipcInbox?: NodeIpcInbox;
  #releaseLifetime?: () => void;
  #ipcClosedByParent = false;
  #spawned = false;
  /** Node's `exitCode`/`signalCode`: set as 'exit' is reported, not when the handle dies. */
  #status: { readonly code: number | null; readonly signal: string | null } | null = null;
  /** Bus the child's script subscribes to for parent-sent `'childMessage'`
   * events; a same-realm child answers by `'parentMessage'`. `'reported'`: its end reached the parent. */
  readonly inboundIpc: EventEmitter = new EventEmitter();

  constructor() {
    super();
    // Node lets an unstarted ChildProcess carry an early spawn failure (execa).
    // No pid, pipes, lifecycle events or process keeping the parent alive.
    for (const key of UNSTARTED) {
      Object.defineProperty(this, key, {
        value: null,
        writable: true,
        configurable: true,
        enumerable: true,
      });
    }
  }

  /** Its process runs. `ipc`: the fork's `serialization`; `null` without an IPC channel. */
  [childStart](
    handle: ProcessHandle,
    ipc: NodeIpcSerialization | null,
    streams: ChildStreams,
  ): void {
    for (const key of UNSTARTED) Reflect.deleteProperty(this, key);
    const reference = new WorkerReference('ProcessWrap');
    const ipcReference = new WorkerReference('PipeWrap');
    this.#reference = reference;
    this.#ipcReference = ipcReference;
    this.handle = handle;
    const receiver = streams.receiver;
    this.#receiver = receiver;
    const owner = receiver?.owner;
    const direct = (run: () => void) => run();
    const queued = receiver?.deliverQueued ?? direct;
    const inline = receiver?.deliverInline ?? direct;
    const tick = this.#tick;
    const parentEnded = () =>
      receiver?.retired() ??
      (isNodeProcessExiting(this.ownerProcess) && (this.#isOwn(handle) || !isGuestDead()));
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
    // A Worker child's bytes for this process's own code: none once its loop has stopped (ADR-0445).
    for (const [i, pipe] of receiver ? [] : pipes.entries()) {
      if (!streams.expose[i === 0 ? 1 : 2]) continue;
      const push = pipe.push;
      Object.defineProperty(pipe, 'push', {
        value: (chunk: unknown) => !parentEnded() && push.call(pipe, chunk),
        configurable: true,
        writable: true,
      });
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
    reference.ref();
    for (const stream of this.stdio) {
      if (stream === null) continue;
      this.#pipeReferences.push(referenceChildPipe(stream, stream === this.stdin));
    }
    // Node: `process.nextTick(onSpawnNT)` once the process exists, ahead of its exit.
    deferTick(() => queued(() => this.#announceSpawn()));
    // Node's end: at exit stdin is destroyed; each readable pipe flows to 'end' (flushStdio,
    // read or not) and closes; 'close' follows the exit and the last pipe's close, ahead
    // of the caller's own listener on that pipe (registered here, first).
    const open = new Set<unknown>(['exit', ...pipes]);
    let closed: { code: unknown; signal: unknown; silent: boolean } | null = null;
    // It died and its children live on: they hold its pipes, not this process.
    const orphans = (): boolean => globalProcessManager.signals.isDying(handle.pid);
    const maybeClose = (): void => {
      if (open.size > 0) return;
      if (closed === null && this.#status !== null && orphans()) {
        closed = { ...this.#status, silent: parentEnded() || this.#ipcClosedByParent };
        this.#releaseKeepalive();
      }
      if (closed === null || closed.silent) return;
      const { code, signal } = closed;
      closed = { code, signal, silent: true };
      if (handle.kind === 'same-realm') {
        if (parentEnded()) release();
        else terminal(() => publish('close', code, signal), true);
      } else {
        this.emitToOwner('close', code, signal);
      }
    };
    const settle = (part: unknown): void => {
      open.delete(part);
      maybeClose();
    };
    for (const pipe of pipes) pipe.once('close', () => settle(pipe));
    if (!receiver) this.#letGoAtDeath(handle, streams);
    const destroyStdin = streams.stdin.destroy;
    const exit = (code: unknown, signal: unknown): void => {
      // A same-realm fork already queued exit behind its spawn tick. A refused
      // tick must not synthesize spawn after disconnect.
      if (!this.#spawned && (!receiver || ipc === null)) inline(() => this.#announceSpawn());
      this.#status = { code: code as number | null, signal: signal as string | null };
      if (receiver && parentEnded()) destroyStdin.call(streams.stdin);
      else streams.stdin.destroy();
      // The parent has no end of a pipe it does not expose: nothing to wait for.
      if (orphans()) pipes.forEach((pipe, i) => !streams.expose[i + 1] && open.delete(pipe));
      // A throw interrupts Node's exit listener before maybeClose.
      if (publish('exit', code, signal) || !this.#receiver) settle('exit');
    };
    // Public fork events follow accepted messages. Nested events also wait
    // for recursive termination to abort a dying ancestor.
    const terminal = (run: () => void, deferEvent = false): void => {
      const defer = deferEvent || (!ownEvent && receiver && (owner || ipc !== null));
      // Cleanup always runs, even when the parent dies before the queued turn.
      if (receiver?.retired()) receiver.run(run);
      else if (defer) {
        deferTask(() => (receiver?.retired() ? receiver.run(run) : queued(run)), this.ownerProcess);
      } else inline(run);
    };
    // The end of the channel and the exit are loop events of their own, in this order: a same-realm
    // child ends inside the turn that sent its last messages, a killed one inside `kill()`.
    let channelRead = ipc === null;
    let ownEvent = false;
    const behindChannel = (run: () => void, deferEvent = false): void => {
      const report = () => terminal(run, deferEvent);
      if (channelRead) {
        report();
        return;
      }
      const end = () => {
        this.finishIpc();
        if (parentEnded()) report();
        else hostSetTimeout(() => enterTurn(report), 0);
      };
      if (parentEnded()) end();
      else hostSetTimeout(() => enterTurn(end), 0);
    };
    // A program's own child: its death is an event of the program's loop (ADR-0749). One started for
    // a host's glue (a job of the terminal, a `sh`) is not its own.
    if (handle.kind === 'same-realm' && !startsUnderHost()) {
      heardByLoop(handle, {
        ended: parentEnded,
        deliver: (hear) => {
          const run = (): void => {
            ownEvent = true;
            hear();
          };
          if (channelRead) return queueIoCompletion(run);
          // The end of its channel first: its pid answers until the exit.
          let cancel = queueIoCompletion(() =>
            enterTurn(() => {
              channelRead = true;
              this.finishIpc();
              cancel = queueIoCompletion(run);
            }),
          );
          return () => cancel();
        },
        turn: (then) => void queueRequestTurn(then).unref(),
      });
    }
    handle.on('exit', (code, signal) => {
      // A signal can end it inside the sender's own call, whose code goes on first.
      behindChannel(() => exit(code, signal), signal !== null && !ownEvent);
    });
    const close = (code: unknown, signal: unknown) => {
      const ended = parentEnded();
      if (ended) {
        release();
        retireEventEmitterListeners(streams.stdout);
        retireEventEmitterListeners(streams.stderr);
      }
      // Node 24 leaves its IPC close count pending after parent disconnect (parity-pinned).
      closed ??= { code, signal, silent: ended || this.#ipcClosedByParent };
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
    const reportClose = bindFrame((code: unknown, signal: unknown) => {
      this.#releaseKeepalive();
      close(code, signal);
      this.inboundIpc.emit('reported');
    });
    handle.on('close', (code, signal) => {
      behindChannel(() => reportClose(code, signal));
    });
    handle.on('peererror', (error) => {
      inline(() => {
        this.emitToOwner('error', error instanceof Error ? error : new Error(String(error)));
        settle('exit'); // No 'exit' comes; 'close' does, unless a listener threw (Node).
      });
    });
    if (ipc !== null) {
      this.connected = true;
      this.channel = parentIpcChannel(ipcReference);
      const inbox = new NodeIpcInbox(this, tick, (message, waited) => {
        if (waited) this.#emitHere('message', message, undefined);
        else this.emitToOwner('message', message, undefined);
      });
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
            tick: (run) => enqueueTick(() => queued(run), [], this.#tickOwner),
            emitError: (error) => this.#emitHere('error', error),
          },
          args,
        );
      this.disconnect = (): void => {
        if (!this.connected) {
          this.emit('error', ipcDisconnected());
          return;
        }
        // An ended child's pipes can end ahead of its channel: Node has read that end by then.
        this.#ipcClosedByParent =
          (handle.exitCode ?? handle.signalCode) === null ||
          !pipes.some((pipe) => pipe._readableState.endEmitted);
        this.finishIpc(true);
        if (handle.kind === 'worker') handle.disconnect();
        else this.#endChildIpc();
      };
      const receive = (message: unknown): void => {
        inline(() => inbox.message(decodeNodeIpcMessage(message, ipc)));
      };
      handle.on('message', receive);
      this.inboundIpc.on('parentMessage', receive);
      handle.on('disconnect', () => {
        // Ended inside the sender's call: read with the exit, behind the sender's ticks and promises.
        if (handle.signalCode === null) inline(() => this.finishIpc());
      });
    }
  }

  /** A parent dead of a signal holds no end of a pipe: its child's input and IPC end. */
  #letGoAtDeath(handle: ProcessHandle, { stdin, expose }: ChildStreams): void {
    const cancel = atGuestDeath(() => {
      if (!this.#isOwn(handle)) return;
      if (expose[0]) stdin.end();
      if (!this.connected) return;
      if (handle.kind === 'worker') {
        handle.disconnect();
        return;
      }
      // As the Worker route's: the child's end, then this one's.
      this.#endChildIpc();
      handle.emit('disconnect');
    });
    handle.on('close', cancel);
  }

  /** A same-realm handle's channel ends at the child behind the messages `send` accepted. */
  #endChildIpc(): void {
    queueMicrotask(() => this.inboundIpc.emit('childDisconnect'));
  }

  #isOwn(handle: ProcessHandle): boolean {
    return !this.#hosted && handle.ppid === (this.ownerProcess as { pid?: unknown }).pid;
  }

  #announceSpawn(): void {
    if (this.#spawned) return;
    this.#spawned = true;
    this.emitToOwner('spawn');
  }

  /** `own`: by this end's `disconnect()`, reported in its caller's async context. */
  private finishIpc(own = false): void {
    if (!this.connected) return;
    this.connected = false;
    this.channel = null;
    this.#ipcInbox?.close();
    if (this.#ipcReference) WorkerReference.dispose(this.#ipcReference);
    this.#tick(() => (own ? this.#emitHere('disconnect') : this.emitToOwner('disconnect')));
  }

  /** The parent. Not `globalThis.process`: a guest can replace it, a bare host has one of its own. */
  get #tickOwner(): { _exiting?: boolean } {
    return (this.#receiver?.process ?? this.ownerBootstrap?.process ?? riftyProcess) as object;
  }

  /** Its `nextTick`. */
  readonly #tick = (run: () => void): void => {
    const deliver = this.#receiver?.deliverQueued;
    if (!deliver) enqueueTick(run, [], this.#tickOwner);
    else if (readActiveNodeProcess() !== null) enqueueTick(() => deliver(run), [], this.#tickOwner);
    // A bare host's throw is the host's: it must not take the other ticks with it.
    else deferTick(() => deliver(run));
  };

  private emitToOwner(event: string, ...args: unknown[]): boolean {
    return runInFrame(this.#frame, () => this.#emitHere(event, ...args), this, []) as boolean;
  }

  /** In the async context current now. */
  #emitHere(event: string, ...args: unknown[]): boolean {
    if (this.#receiver) {
      if (this.#receiver.retired()) return false;
      super.emit(event, ...args);
      return true;
    }
    if (isNodeProcessExiting(this.ownerProcess)) return false;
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
    releaseOwnerLoop = (child) => {
      child.#hosted = true;
      child.#releaseKeepalive();
    };
  }

  #releaseKeepalive(): void {
    if (this.#reference) WorkerReference.dispose(this.#reference);
    for (const reference of this.#pipeReferences) WorkerReference.dispose(reference);
  }

  ref(): void {
    this.#reference?.ref();
  }

  unref(): void {
    this.#reference?.unref();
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

  /** Node's: a program may replace it on the prototype (nyc). `child_process.ts` gives it. */
  declare spawn: (options: object) => number;

  kill(sig: string | number = 'SIGTERM'): boolean {
    assertGuestAlive();
    const signal = childSignal(sig);
    const handle = this.handle;
    if (!handle || this.#status !== null) return false;
    const name = signal === 0 ? null : deliverableSignal(signal, 'child_process.ChildProcess.kill');
    this.killed = true;
    // Ended but its exit not yet reported: kill(2) on an unreaped process succeeds.
    if (name === null || handle.exitCode !== null || handle.signalCode !== null) return true;
    if (handle.kind === 'same-realm') {
      queueMicrotask(() => handle.signal(name));
      return true;
    }
    return handle.signal(name);
  }
}

/** Node's `convertToValidSignal`: a name in any case, or a number some name has. */
function childSignal(signal: unknown): number {
  if (signal === 0 || (typeof signal === 'number' && signalName(signal) !== undefined)) {
    return signal as number;
  }
  const name = typeof signal === 'string' ? signal.toUpperCase() : undefined;
  if (!isSignalName(name)) throw unknownSignal(signal);
  return SIGNALS[name];
}

/**
 * A spawn that never produces a process — a `cwd` it cannot enter, a command
 * the machine lacks — reports it asynchronously on the returned object (no
 * pid, `'error'` then `'close'` with the negative errno, which this returns), never by throwing
 * and never as a process that ran: tools branch on `error.code`.
 *
 * Node's order (24.16.0, `missing-command-error`): `'error'`; each pipe flows
 * to `'end'` (flushStdio, even unread: execa's get-stream settles on it);
 * stderr closes, then stdout, whose close emits the child's `'close'`; stdin
 * closes last.
 */
export function failedSpawn(
  child: ChildProcess,
  error: Error,
  errno: number,
  stdio: ReturnType<typeof resolveWorkerStdio> | null = null,
): number {
  const owner = publicNodeProcess();
  const { Duplex, Writable } = processStreams(owner);
  const expose = stdio?.expose ?? [false, true, true];
  // Like a pipe socket, EOF ends the writable half. Handle close follows the error tick.
  const ended = () =>
    new Duplex({
      read() {},
      allowHalfOpen: false,
      autoDestroy: false,
      destroy(error: Error | null, done: (error: Error | null) => void) {
        deferTick(() => deferTask(() => done(error)));
      },
    } as ConstructorParameters<typeof Duplex>[0]);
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
  // Own fields: they shadow the live child's accessors.
  const fields = {
    // Node leaves `pid` undefined when the process never existed.
    pid: undefined,
    stdin,
    stdout,
    stderr,
    stdio: [stdin, stdout, stderr, ...Array((stdio?.slots ?? 3) - 3).fill(null)],
    exitCode: null as number | null,
    signalCode: null,
    killed: false,
    connected: false,
    kill: () => false,
    // No handle holds the loop: Node's ref/unref of a dead handle do nothing.
    ref: () => {},
    unref: () => {},
  };
  Object.defineProperties(child, Object.getOwnPropertyDescriptors(fields));
  const tick = (run: () => void) => (owner as { nextTick(run: () => void): void }).nextTick(run);
  const closeIpc = (report: (emit: () => void) => void): void => {
    Object.assign(child, { connected: false, channel: null });
    report(() => child.emit('disconnect'));
  };
  // Node's channel is open until the failure is told: what is sent meets no peer (EPIPE).
  if (stdio?.ipc)
    Object.assign(child, {
      connected: true,
      channel: parentIpcChannel({ ref() {}, unref() {} }),
      send: (...args: unknown[]) =>
        sendNodeIpc(
          {
            owner: 'child_process',
            connected: child.connected,
            serialization: null,
            peerClosed: true,
            post() {},
            tick,
            emitError: (error) => child.emit('error', error),
          },
          args,
        ),
      disconnect() {
        if (child.connected) closeIpc(tick);
        else child.emit('error', ipcDisconnected());
      },
    });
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
  // Node drains stdout, then stderr. A collector can destroy either before EOF.
  const flush = () => {
    const pipe = [stdout, stderr].find((p) => p && !p.destroyed && !p.writableFinished);
    if (pipe) {
      pipe.push(null);
      pipe.resume();
    } else {
      for (const output of pipes) output.destroy();
    }
  };
  for (const stream of pipes) {
    stream.once('close', () => {
      if (--open === 0) close();
      else if (!stream.writableFinished) flush();
    });
    stream.once('finish', flush);
  }
  // The failed launch precedes the first readable tick on its pipes.
  tick(() => {
    Object.assign(child, { exitCode: errno });
    child.emit('error', error);
    if (pipes.length > 0) flush();
    // The channel is the last thing open: its end closes the child, then disconnects.
    else if (!child.connected) close();
    if (child.connected)
      closeIpc((emit) =>
        deferTask(() => {
          if (pipes.length === 0) close();
          emit();
        }),
      );
  });
  return errno;
}
