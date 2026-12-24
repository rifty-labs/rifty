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
import { createPortLog } from '../internal/message-port-log.ts';
import {
  cloneTransferring,
  keptPeer,
  messagePortSync,
  partedPort,
} from '../internal/message-port-ref.ts';
import { referenceParentPort } from '../internal/worker-reference.ts';
import { evalModuleGap, isModuleSource } from './node-entry-eval-name.ts';
import {
  type NodeEntryThreadPort,
  buildConfiguredNodeEntryWorkerEntry,
  getConfiguredNodeEntryWorkerUrl,
} from './node-entry-runtime-config.ts';
import type { NodeProcessContextSnapshot } from './process-context.ts';
import { nodeProcessWorkerIpc } from './process.ts';
import type { WorkerErrorWire } from './worker-error-serdes.ts';
import { nodeCloneError } from './worker_threads-clone-error.ts';
import { type WorkerPort, createWorkerPort } from './worker_threads-port.ts';
import { WorkerStdio } from './worker_threads-stdio.ts';
import {
  readConstructorTransferList,
  readPostTransferList,
} from './worker_threads-transfer-list.ts';

/** A kernel message cloned at the call, with what moved into its clone. */
interface KernelMessage {
  readonly message: unknown;
  readonly transfer: readonly Transferable[];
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
  message(msg: unknown): void;
  error(wire: WorkerErrorWire): void;
  peerError(error: unknown): void;
  exit(code: number): void;
}

const POST = 'worker_threads.Worker.postMessage';

/** Before a guest may replace `crypto`. */
const randomUUID = globalThis.crypto?.randomUUID?.bind(globalThis.crypto);

function oneEndStays(transfer: readonly Transferable[]): void {
  if (transfer.some((item) => partedPort(item, transfer)))
    throw new NotImplementedError(
      'worker_threads.Worker.transferList.MessagePort',
      "the pair's other end is not known to be in this thread (it moved, or came from another): neither thread would hear that the other ended",
    );
}

export class KernelThread {
  /** ADR-0449 §1: Node's stdout/stderr streams. */
  readonly stdio: WorkerStdio;
  private handle: ProcessHandle | null = null;
  /** Its end was observed (its 'exit' follows, or was refused at the owner's exit). */
  private ended = false;
  /** The structured clone taken at construction, carried to the thread as is. */
  private workerData: KernelMessage | undefined;
  /** Its ports whose kept ends this realm reads (`receiveMessageOnPort`). */
  private ports: readonly NodeEntryThreadPort[] = [];

  constructor(owner: unknown, capture: { readonly stdout: boolean; readonly stderr: boolean }) {
    this.stdio = new WorkerStdio(owner as { stdout?: unknown }, capture);
  }

  get running(): boolean {
    return this.handle !== null && !this.ended;
  }

  /** Fail before a caller can block in Atomics.wait (no async error reaches it); clone once, as Node. */
  takeWorkerData(value: unknown, transferList: unknown, source?: string): void {
    const transfer = readConstructorTransferList(transferList);
    // `make-synchronous`: its creator waits next, for a thread that cannot start.
    if (
      source !== undefined &&
      transfer.some((item) => keptPeer(item)?.fresh) &&
      isModuleSource(source)
    )
      throw evalModuleGap();
    oneEndStays(transfer);
    if (value === undefined && transfer.length === 0) return;
    this.workerData = cloneAtCall(value, transfer, 'worker_threads.Worker.workerData');
    // Again after the clone: a getter of the data may have posted on the port, closed or moved its peer.
    oneEndStays(transfer);
    this.ports = this.workerData.transfer.flatMap((port, i) => {
      const peer = keptPeer(transfer[i] as object);
      if (peer === undefined) return [];
      const log = peer.fresh ? createPortLog() : null;
      const link = { log, closed: `rifty.port.closed.${randomUUID?.()}` };
      messagePortSync()?.keep(peer.port, link);
      return [{ port: port as MessagePort, ...link }];
    });
  }

  start(thread: ThreadStart, events: ThreadEvents): void {
    if (getConfiguredNodeEntryWorkerUrl() === null) {
      throw new NotImplementedError(
        'worker_threads.Worker.node-entry',
        'kernel-backed Worker requires setNodeEntryWorkerUrl(...)',
      );
    }
    const workerData = this.workerData?.message;
    const entry = buildConfiguredNodeEntryWorkerEntry({
      kind: 'worker-thread',
      remoteFs: true,
      threadId: thread.threadId,
      ...(thread.source === undefined ? {} : { source: thread.source }),
      // It travels by postMessage only (creator, host, thread): a SharedArrayBuffer stays shared.
      ...(workerData === undefined ? {} : { workerData }),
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
      handle.on('message', (msg) => events.message(msg));
      handle.on('ipc:error', (wire) => events.error(wire as WorkerErrorWire));
      events.online();
    }
    observeProcessTerminalOutcome(handle, (outcome) => {
      this.ended = true;
      if (outcome.kind === 'peererror') events.peerError(outcome.error);
      else events.exit(typeof outcome.code === 'number' ? outcome.code : 1);
    });
  }

  post(msg: unknown, transferList: unknown): void {
    const transfer = readPostTransferList(transferList, POST);
    if (this.handle?.kind === 'worker') sendKernelMessage(this.handle, msg, transfer, POST);
    // The start failed ('error' follows): Node clones and moves the list at the call all the same.
    else cloneAtCall(msg, transfer, POST);
  }

  kill(): void {
    this.handle?.kill('SIGKILL');
  }
}

/** The thread's own side: `parentPort` over its process IPC. */
export function kernelThreadPort(
  process: unknown,
  deliver: (port: WorkerPort, msg: unknown) => void,
): WorkerPort {
  const ipc = nodeProcessWorkerIpc(process);
  const port = createWorkerPort((msg, transferList) => {
    const surface = 'worker_threads.parentPort.postMessage';
    const transfer = readPostTransferList(transferList, surface, port);
    if (!sendKernelMessage(ipc, msg, transfer, surface)) {
      throw new NotImplementedError(surface, 'kernel worker_threads IPC is closed');
    }
  });
  referenceParentPort(port);
  ipc.onMessage((msg) => deliver(port, msg));
  return port;
}

/** The list is read and checked first (its refusal is Node's first), then the value's clone. */
function sendKernelMessage(
  channel: { send(message: unknown, transfer?: readonly Transferable[]): boolean },
  message: unknown,
  transfer: readonly Transferable[],
  surface: string,
): boolean {
  assertCloneable(message);
  try {
    return channel.send(message, transfer);
  } catch (error) {
    throw nodeCloneError(error, surface);
  }
}

/**
 * Node's clone at the call (`workerData` at `new Worker`, a post to a thread that failed to start): the
 * list moves now — a buffer detaches, a port leaves — and travels on as the clone's own transfer.
 */
function cloneAtCall(
  value: unknown,
  transfer: readonly Transferable[],
  surface: string,
): KernelMessage {
  assertCloneable(value);
  try {
    const moved = cloneTransferring({ value, transfer }, transfer) as {
      value: unknown;
      transfer: Transferable[];
    };
    return { message: moved.value, transfer: moved.transfer };
  } catch (error) {
    throw nodeCloneError(error, surface);
  }
}
