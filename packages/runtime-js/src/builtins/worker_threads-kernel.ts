/**
 * A `worker_threads` thread in its own kernel Worker: its spawn, its stdio and the structured-clone
 * channel of both sides. Needs SharedArrayBuffer; comes with the node-entry worker URL
 * (`kernel-workers.ts`).
 */

import { NotImplementedError } from '@riftydev/io';
import {
  type ProcessHandle,
  type SpawnWorkerSpec,
  globalProcessManager,
  observeProcessTerminalOutcome,
} from '@riftydev/kernel';
import { assertCloneable } from '../internal/clone-marks.ts';
import { type MovedPort, PortEnds, postedBy } from '../internal/message-port-link.ts';
import { createPortLog } from '../internal/message-port-log.ts';
import {
  type ThreadEnds,
  cloneLeaving,
  isDetachedMessagePort,
  keptPeer,
  messagePortSync,
  portLinks,
} from '../internal/message-port-ref.ts';
import { hostSetTimeout } from '../internal/node-ipc-inbox.ts';
import { referenceParentPort } from '../internal/worker-reference.ts';
import { evalModuleGap, isModuleSource } from './node-entry-eval-name.ts';
import {
  type NodeEntryThreadPort,
  buildConfiguredNodeEntryWorkerEntry,
  getConfiguredNodeEntryWorkerUrl,
} from './node-entry-runtime-config.ts';
import type { NodeProcessContextSnapshot } from './process-context.ts';
import { publicNodeProcess } from './process-public.ts';
import { nodeProcessWorkerIpc } from './process.ts';
import { outputsOf } from './stdio-fd-source.ts';
import type { WorkerErrorWire } from './worker-error-serdes.ts';
import { nodeCloneError } from './worker_threads-clone-error.ts';
import { type WorkerPort, createWorkerPort } from './worker_threads-port.ts';
import { WorkerStdio } from './worker_threads-stdio.ts';
import {
  readConstructorTransferList,
  readPostTransferList,
} from './worker_threads-transfer-list.ts';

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
}

const POST = 'worker_threads.Worker.postMessage';

/** What goes between a thread and its creator: a message, and the ports of its list with their ends. */
type Envelope = readonly [message: unknown, ports?: readonly MovedPort[]];

export class KernelThread {
  /** ADR-0449 §1: Node's stdout/stderr streams. */
  readonly stdio: WorkerStdio;
  private handle: ProcessHandle | null = null;
  /** Its end was observed (its 'exit' follows, or was refused at the owner's exit). */
  private ended = false;
  /** The structured clone taken at construction, carried to the thread as is. */
  private workerData: KernelMessage<ThreadData> | undefined;
  /** The ports it starts with. */
  private ports: readonly NodeEntryThreadPort[] = [];
  private readonly ends: ThreadEnds = new PortEnds();

  constructor(owner: unknown, capture: { readonly stdout: boolean; readonly stderr: boolean }) {
    this.stdio = new WorkerStdio(owner as { stdout?: unknown }, capture);
  }

  get running(): boolean {
    return this.handle !== null && !this.ended;
  }

  /**
   * Fail before a caller can block in Atomics.wait (no async error reaches it); clone once, as Node,
   * with the creator's `setEnvironmentData` entries: what both hold stays one object.
   */
  takeWorkerData(
    value: unknown,
    transferList: unknown,
    environment: Map<unknown, unknown>,
    source?: string,
  ): void {
    const transfer = readConstructorTransferList(transferList);
    // `make-synchronous`: its creator waits next, for a thread that cannot start.
    if (
      source !== undefined &&
      transfer.some((item) => keptPeer(item)?.fresh) &&
      isModuleSource(source)
    )
      throw evalModuleGap();
    if (value === undefined && transfer.length === 0 && environment.size === 0) return;
    const peers = transfer.map((item) => keptPeer(item)?.port);
    const { data, ports } = moving(transfer, (ports) => ({
      data: cloneAtCall<ThreadData>(
        {
          ...(value === undefined ? {} : { workerData: value }),
          ...(environment.size === 0 ? {} : { environmentData: environment }),
        },
        transfer,
        'worker_threads.Worker.workerData',
      ),
      ports,
    }));
    this.workerData = data;
    this.ports = ports.map((moved) => {
      const at = transfer.indexOf(moved.port);
      // After the clone: a getter of the data may have posted on the port, or closed its peer.
      const peer = peers[at];
      const fresh = peer !== undefined && !isDetachedMessagePort(peer) && postedBy(moved) === 0;
      const log = fresh ? createPortLog() : null;
      if (fresh && log !== null) messagePortSync()?.keep(peer, log);
      return { ...moved, port: data.transfer[at] as MessagePort, log };
    });
    portLinks()?.sent(this.ends, ports);
  }

  start(thread: ThreadStart, events: ThreadEvents): void {
    if (getConfiguredNodeEntryWorkerUrl() === null) {
      throw new NotImplementedError(
        'worker_threads.Worker.node-entry',
        'kernel-backed Worker requires setNodeEntryWorkerUrl(...)',
      );
    }
    const entry = buildConfiguredNodeEntryWorkerEntry({
      kind: 'worker-thread',
      outputs: outputsOf(publicNodeProcess()),
      remoteFs: true,
      threadId: thread.threadId,
      ...(thread.source === undefined ? {} : { source: thread.source }),
      // It travels by postMessage only (creator, host, thread): a SharedArrayBuffer stays shared.
      ...this.workerData?.message,
      ...(this.ports.length === 0 ? {} : { ports: this.ports }),
      ...(thread.execArgv.length === 0 ? {} : { execArgv: thread.execArgv }),
    });
    if (thread.process === null) {
      throw new Error('worker_threads.Worker: kernel Node process context is unavailable');
    }
    const { pid, ppid, cwd } = thread.process;
    const spec: SpawnWorkerSpec = {
      entry,
      argv: ['rifty', thread.script],
      env: { ...thread.env },
      cwd,
      // serve:true: the kernel never drain-reaps the worker; its node-entry
      // bootstrap drains it without a cap and exits the Node way (ADR-0446 §5).
      serve: true,
      // A port in workerData moves with the init message; a buffer there was moved at the call.
      ...(this.workerData === undefined ? {} : { transfer: this.workerData.transfer }),
    };
    this.ports = []; // the logs are the two ends' now
    const handle = globalProcessManager.spawnWorkerThread(spec, { pid, ppid }, { cwd });
    this.handle = handle;
    if (handle.kind === 'worker') {
      this.stdio.attach(handle.stdout(), handle.stderr());
      handle.on('message', (envelope) => {
        const [message, ports = []] = envelope as Envelope;
        portLinks()?.received(this.ends, ports);
        events.message(message, () => portLinks()?.adopt(ports));
      });
      handle.on('ipc:error', (wire) => events.error(wire as WorkerErrorWire));
      events.online();
    }
    observeProcessTerminalOutcome(handle, (outcome) => {
      this.ended = true;
      if (outcome.kind === 'peererror') events.peerError(outcome.error);
      else this.endPorts(() => events.exit(typeof outcome.code === 'number' ? outcome.code : 1));
    });
  }

  /** The thread is gone, or never came: so are its ports. */
  endPorts(then?: () => void): void {
    if (this.ends.size > 0) portLinks()?.over(this.ends, then);
    else then?.();
  }

  post(msg: unknown, transferList: unknown): void {
    const transfer = readPostTransferList(transferList, POST);
    const { handle } = this;
    moving(transfer, (ports) => {
      // The start failed ('error' follows), or the thread is over and 'exit' follows: Node clones and moves
      // the list at the call all the same.
      if (handle?.kind !== 'worker' || !sendKernelMessage(handle, msg, transfer, POST, ports))
        cloneAtCall(msg, transfer, POST);
      portLinks()?.sent(this.ends, ports);
    });
  }

  kill(): void {
    this.handle?.kill('SIGKILL');
  }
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
    if (!moving(transfer, (ports) => sendKernelMessage(ipc, msg, transfer, surface, ports))) {
      throw new NotImplementedError(surface, 'kernel worker_threads IPC is closed');
    }
  });
  const waiting: Envelope[] = [];
  let closed = false;
  const heard = (): boolean =>
    port.listenerCount('message') > 0 || typeof port.onmessage === 'function';
  const give = ([message, ports = []]: Envelope): void => {
    portLinks()?.adopt(ports);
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

/** `send` with the ends of the listed ports. */
function moving<T>(transfer: readonly Transferable[], send: (ports: readonly MovedPort[]) => T): T {
  const links = transfer.length === 0 ? undefined : portLinks();
  return links === undefined ? send([]) : links.move(transfer, send);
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
    if (channel.send(envelope, transfer)) return true;
  } catch (error) {
    throw nodeCloneError(error, surface);
  }
  assertCloneable(message);
  return false;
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
