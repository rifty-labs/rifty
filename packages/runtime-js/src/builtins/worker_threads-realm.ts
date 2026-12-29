/**
 * A `worker_threads` thread in its own Worker realm: its stdio and the structured-clone channel of
 * both sides. How the realm starts is `StartThreadRealm`: a kernel Worker with isolation
 * (`worker_threads-kernel.ts`), the owner's without (`ipc/no-coi-thread.ts`).
 */

import { NotImplementedError, type Readable } from '@riftydev/io';
import { assertCloneable, clonesMemory } from '../internal/clone-marks.ts';
import { groupHooks } from '../internal/group-hooks.ts';
import { type MovedPort, PortEnds } from '../internal/message-port-link.ts';
import {
  type ThreadEnds,
  cloneLeaving,
  isDetachedMessagePort,
  portLinks,
} from '../internal/message-port-ref.ts';
import type { PortMessageCodec } from '../internal/message-port-sync.ts';
import { hostSetTimeout } from '../internal/node-ipc-inbox.ts';
import { awaitInVain } from '../internal/thread-refusals.ts';
import { underWasm } from '../internal/under-wasm.ts';
import { referenceParentPort } from '../internal/worker-reference.ts';
import type { NodeEntryWorkerThreadLaunch } from './node-entry-runtime-config.ts';
import type { NodeProcessContextSnapshot } from './process-context.ts';
import { terminateFatal } from './process-lifecycle-events.ts';
import { publicNodeProcess } from './process-public.ts';
import { nodeProcessWorkerIpc } from './process.ts';
import { outputsOf } from './stdio-fd-source.ts';
import type { WorkerErrorWire } from './worker-error-serdes.ts';
import {
  isSharedRefusal,
  isThreadRefusal,
  nodeCloneError,
  portRefusal,
} from './worker_threads-clone-error.ts';
import { type WorkerPort, createWorkerPort } from './worker_threads-port.ts';
import { WorkerStdio } from './worker_threads-stdio.ts';
import {
  readConstructorTransferList,
  readPostTransferList,
} from './worker_threads-transfer-list.ts';

const MessagePortClass = globalThis.MessagePort;

/** A kernel message cloned at the call, with what moved into its clone. */
interface KernelMessage<T = unknown> {
  readonly message: T;
  readonly transfer: readonly Transferable[];
}

interface ThreadData {
  readonly workerData?: unknown;
  readonly environmentData?: Map<unknown, unknown>;
}

interface ThreadStart {
  readonly script: string;
  /** The program itself (`{ eval: true }`); `script` is then its name. */
  readonly source?: string | undefined;
  readonly threadId: number;
  readonly env: Readonly<Record<string, string>>;
  readonly execArgv: readonly string[];
  readonly process: NodeProcessContextSnapshot | null;
}

/** What the thread's `Worker` does with each of its events. */
interface ThreadEvents {
  online(): void;
  /** `adopt`: before the program gets it. */
  message(msg: unknown, adopt: () => void): void;
  error(wire: WorkerErrorWire): void;
  peerError(error: unknown): void;
  exit(code: number): void;
  /** Its creator's program is over: nothing more is told, what it held is let go. */
  over(): void;
}

/** What a thread's realm tells its creator. */
export interface ThreadRealmEvents {
  message(envelope: unknown): void;
  error(wire: unknown): void;
  peerError(error: unknown): void;
  exit(code: number): void;
  over(): void;
}

export interface ThreadRealm {
  readonly stdout: Readable;
  readonly stderr: Readable;
  send(message: unknown, transfer?: readonly Transferable[]): boolean;
  kill(): void;
}

/** `null`: it never ran; `events` say why. */
export type StartThreadRealm = (
  launch: NodeEntryWorkerThreadLaunch,
  program: {
    readonly argv: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    readonly process: NodeProcessContextSnapshot | null;
    /** Moves with `launch`. */
    readonly transfer: readonly Transferable[];
  },
  events: ThreadRealmEvents,
) => ThreadRealm | null;

const POST = 'worker_threads.Worker.postMessage';
const WORKER_DATA = 'worker_threads.Worker.workerData';

/** What goes between a thread and its creator: a message, and the ports of its list with their ends. */
type Envelope = readonly [message: unknown, ports?: readonly MovedPort[]];

export class KernelThread {
  /** ADR-0449 §1: Node's stdout/stderr streams. */
  readonly stdio: WorkerStdio;
  private realm: ThreadRealm | null = null;
  private readonly startRealm: StartThreadRealm;
  /** Its end was observed (its 'exit' follows, or was refused at the owner's exit). */
  private ended = false;
  /** The refusal of its memory that WebAssembly had for this thread. */
  private missed: unknown = null;
  /** The structured clone taken at construction, carried to the thread as is. */
  private workerData: KernelMessage<ThreadData> | undefined;
  /** The ports it starts with. */
  private ports: readonly MovedPort[] = [];
  private readonly ends: ThreadEnds = new PortEnds();

  constructor(
    owner: unknown,
    capture: { readonly stdout: boolean; readonly stderr: boolean },
    startRealm: StartThreadRealm,
  ) {
    this.startRealm = startRealm;
    this.stdio = new WorkerStdio(owner as { stdout?: unknown }, capture);
  }

  get running(): boolean {
    return this.realm !== null && !this.ended;
  }

  /**
   * Fail before a caller can block in Atomics.wait (no async error reaches it); clone once, as Node,
   * with the creator's `setEnvironmentData` entries: what both hold stays one object.
   */
  takeWorkerData(value: unknown, transferList: unknown, environment: Map<unknown, unknown>): void {
    const transfer = readConstructorTransferList(transferList);
    if (value === undefined && transfer.length === 0 && environment.size === 0) return;
    const { data, ports } = moving(transfer, WORKER_DATA, (ports) => ({
      data: cloneAtCall<ThreadData>(
        {
          ...(value === undefined ? {} : { workerData: value }),
          ...(environment.size === 0 ? {} : { environmentData: environment }),
        },
        transfer,
        WORKER_DATA,
      ),
      ports,
    }));
    this.workerData = data;
    this.ports = ports.map((moved) => ({
      ...moved,
      port: data.transfer[transfer.indexOf(moved.port)] as MessagePort,
    }));
    sentPorts(this.ends, ports);
  }

  start(thread: ThreadStart, events: ThreadEvents): void {
    const launch: NodeEntryWorkerThreadLaunch = {
      kind: 'worker-thread',
      outputs: outputsOf(publicNodeProcess()),
      remoteFs: true,
      threadId: thread.threadId,
      ...(thread.source === undefined ? {} : { source: thread.source }),
      // It travels by postMessage only (creator, host, thread): a SharedArrayBuffer stays shared.
      ...this.workerData?.message,
      ...(this.ports.length === 0 ? {} : { ports: this.ports }),
      ...(thread.execArgv.length === 0 ? {} : { execArgv: thread.execArgv }),
    };
    this.realm = this.startRealm(
      launch,
      {
        argv: ['rifty', thread.script],
        env: { ...thread.env },
        process: thread.process,
        // A port in workerData moves with the init message; a buffer there was moved at the call.
        transfer: this.workerData?.transfer ?? [],
      },
      {
        message: (envelope) => {
          const [message, ports = []] = envelope as Envelope;
          portLinks()?.received(this.ends, ports);
          events.message(message, () => adoptPorts(ports));
        },
        error: (wire) => events.error(wire as WorkerErrorWire),
        peerError: (error) => {
          this.ended = true;
          events.peerError(error);
        },
        exit: (code) => {
          this.ended = true;
          this.endPorts(() => events.exit(code));
        },
        over: () => {
          this.ended = true;
          events.over();
        },
      },
    );
    this.ports = []; // the logs are the two ends' now
    if (this.realm === null) return;
    this.stdio.attach(this.realm.stdout, this.realm.stderr);
    events.online();
  }

  /** The thread is gone, or never came: so are its ports. */
  endPorts(then?: () => void): void {
    if (this.ends.size > 0) portLinks()?.over(this.ends, then);
    else then?.();
  }

  post(msg: unknown, transferList: unknown): void {
    // The glue of the compiled code dropped the refusal and speaks on to a thread without its memory:
    // the code would wait for that thread for ever. The program ends here, saying why.
    if (this.missed !== null && underWasm()) throw terminateFatal(this.missed) ?? this.missed;
    const transfer = readPostTransferList(transferList, POST);
    const { realm } = this;
    try {
      moving(transfer, POST, (ports) => {
        // The start failed ('error' follows), or the thread is over and 'exit' follows: Node clones and moves
        // the list at the call all the same.
        if (realm === null || !sendKernelMessage(realm, msg, transfer, POST, ports))
          cloneAtCall(msg, transfer, POST);
        sentPorts(this.ends, ports);
      });
    } catch (error) {
      // A buffer alone may be sent again as a copy; for a memory there is no other way.
      if (isSharedRefusal(error) && underWasm() && clonesMemory(msg)) this.missed = error;
      if (isThreadRefusal(error))
        for (const port of portLinks()?.refused(transfer) ?? [])
          awaitInVain({ hasRef: () => !isDetachedMessagePort(port) }, error);
      throw error;
    }
  }

  kill(): void {
    this.realm?.kill();
  }
}

export function threadProcess(
  process: NodeProcessContextSnapshot | null,
): NodeProcessContextSnapshot {
  if (process !== null) return process;
  throw new Error('worker_threads.Worker: kernel Node process context is unavailable');
}

/** The thread's own side: `parentPort` over its process IPC. A message nobody listens for waits, as Node's. */
export function kernelThreadPort(
  process: unknown,
  deliver: (port: WorkerPort, msg: unknown) => void,
): WorkerPort {
  const ipc = nodeProcessWorkerIpc(process);
  const port = createWorkerPort((msg, transferList) => {
    const surface = 'worker_threads.parentPort.postMessage';
    const transfer = readPostTransferList(transferList, surface, port);
    if (
      !moving(transfer, surface, (ports) => sendKernelMessage(ipc, msg, transfer, surface, ports))
    ) {
      throw new NotImplementedError(surface, 'kernel worker_threads IPC is closed');
    }
  });
  const waiting: Envelope[] = [];
  let closed = false;
  const heard = (): boolean =>
    port.listenerCount('message') > 0 || typeof port.onmessage === 'function';
  const give = ([message, ports = []]: Envelope): void => {
    adoptPorts(ports);
    deliver(port, message);
  };
  const deliverWaiting = (): void => {
    if (waiting.length > 0 && heard()) give(waiting.shift() as Envelope);
  };
  // A turn for each, as the ones that come later have.
  referenceParentPort(port, () => {
    for (const _ of waiting) hostSetTimeout(deliverWaiting, 0);
  });
  // What still waits is lost, whoever listens then.
  const { close } = port;
  port.close = () => {
    closed = true;
    for (const [, ports] of waiting) if (ports) portLinks()?.drop(ports);
    waiting.length = 0;
    close();
  };
  ipc.onMessage((envelope) => {
    if (closed) return portLinks()?.drop((envelope as Envelope)[1] ?? []);
    if (waiting.length === 0 && heard()) return give(envelope as Envelope);
    waiting.push(envelope as Envelope);
    if (heard()) hostSetTimeout(deliverWaiting, 0);
  });
  return port;
}

/** `undefined`: no port moves between threads here. */
const portCodec = (): PortMessageCodec | undefined =>
  groupHooks.threadRealms?.ports?.portMessageCodec;

function sentPorts(ends: ThreadEnds, ports: readonly MovedPort[]): void {
  const codec = portCodec();
  if (codec !== undefined) portLinks()?.sent(ends, ports, codec);
}

/** Before the program gets the message they came in. */
function adoptPorts(ports: readonly MovedPort[]): void {
  const codec = portCodec();
  if (codec !== undefined) portLinks()?.adopt(ports, codec);
}

/** `send` with the ends of the listed ports: they tell each other of their end in shared memory. */
function moving<T>(
  transfer: readonly Transferable[],
  surface: string,
  send: (ports: readonly MovedPort[]) => T,
): T {
  const codec = portCodec();
  if (codec === undefined && transfer.some((item) => item instanceof MessagePortClass)) {
    throw portRefusal(surface);
  }
  const links = transfer.length === 0 ? undefined : portLinks();
  return links === undefined || codec === undefined ? send([]) : links.move(transfer, codec, send);
}

/**
 * The list is read and checked first (its refusal is Node's first), then the value's clone: a sent one
 * by the port's own admission (`clone-admission.ts`).
 */
function sendKernelMessage(
  channel: { send(message: unknown, transfer?: readonly Transferable[]): boolean },
  message: unknown,
  transfer: readonly Transferable[],
  surface: string,
  ports: readonly MovedPort[],
): boolean {
  const envelope: Envelope = ports.length === 0 ? [message] : [message, ports];
  try {
    return channel.send(envelope, transfer);
  } catch (error) {
    throw nodeCloneError(error, surface);
  }
}

/**
 * Node's clone at the call (`workerData` at `new Worker`, a post to a thread that failed to start): the
 * list moves now — a buffer detaches, a port leaves — and travels on as the clone's own transfer.
 */
function cloneAtCall<T>(
  value: T,
  transfer: readonly Transferable[],
  surface: string,
): KernelMessage<T> {
  assertCloneable(value);
  try {
    const moved = cloneLeaving({ value, transfer }, transfer) as {
      value: T;
      transfer: Transferable[];
    };
    return { message: moved.value, transfer: moved.transfer };
  } catch (error) {
    throw nodeCloneError(error, surface);
  }
}
