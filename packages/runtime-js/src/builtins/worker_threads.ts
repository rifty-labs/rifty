/**
 * Node-compatible `node:worker_threads` (subset).
 *
 * In SAB/COI-capable playground realms, `Worker` spawns a real kernel-backed
 * node-entry worker process and routes `parentPort` over fork IPC. Plain
 * vitest/Node realms keep a loud same-realm fallback for conformance and API
 * tests; it is not used for threaded WASI packages such as Rolldown in-browser.
 */

import {
  NotImplementedError,
  type Readable,
  admitTask,
  bytesToString,
  deferTask,
  primordials,
  retireEventEmitterListeners,
} from '@riftydev/io';
import { asyncContext, runInFrame } from '@riftydev/io/internal';
import { assertGuestAlive } from '@riftydev/kernel/internal';
import { dirname, isAbsolute, joinPath, normalizePath } from '@riftydev/vfs/internal';
import {
  assertCloneable,
  isMarkedAsUncloneable,
  isMarkedAsUntransferable,
  markAsUncloneable,
  markAsUntransferable,
} from '../internal/clone-marks.ts';
import { threadRealms } from '../internal/group-hooks.ts';
import { HostFunction } from '../internal/host-function.ts';
import { nodeMessageChannel } from '../internal/message-port-ref.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { markUncountedSource } from '../internal/pending-imports.ts';
import { fileURLToPathPosix, isNodeUrl } from '../internal/posix-file-url.ts';
import { throwFromTick } from '../internal/realm-error-traps.ts';
import { sameRealmLoader } from '../internal/same-realm-loader.ts';
import { isSandboxToolchainRealm } from '../internal/sandbox-toolchain-realm.ts';
import {
  type WorkerReferences,
  attachWorkerReferences,
  referenceWorker,
} from '../internal/worker-reference.ts';
import { coverage } from '../module-loader/coverage-edits.ts';
import { isTypeScriptFile } from '../module-loader/resolved-module-read.ts';
import { EventEmitter } from './events.ts';
import { syncMirror } from './fs-sync-mirror.ts';
import { WORKER_EVAL } from './node-entry-eval-name.ts';
import { readNodeEntryBootstrapIfPresent } from './node-entry-runtime-config.ts';
import {
  readActiveNodeProcessBootstrap,
  setActiveNodeProcessBootstrap,
} from './process-bootstrap-identity.ts';
import { type NodeProcessContextSnapshot, snapshotNodeProcessContext } from './process-context.ts';
import { isNodeProcessExiting } from './process-lifecycle-events.ts';
import { publicNodeProcess } from './process-public.ts';
import { getProcessCwd } from './process.ts';
import { type WorkerErrorWire, deserializeWorkerError } from './worker-error-serdes.ts';
import { isThreadRefusal } from './worker_threads-clone-error.ts';
import { type WorkerLaunch, resolveWorkerLaunch, sameRealmStdio } from './worker_threads-launch.ts';
import { type WorkerPort, createWorkerPort, deliverToPort } from './worker_threads-port.ts';
import type { KernelThread } from './worker_threads-realm.ts';

interface WorkerOptions {
  workerData?: unknown;
  transferList?: unknown;
  env?: Record<string, string | undefined> | null;
  eval?: boolean;
  execArgv?: readonly string[] | null;
  stdin?: boolean;
  stdout?: boolean;
  stderr?: boolean;
}

function snapshotWorkerEnvironment(
  env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const snapshot: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) snapshot[key] = String(value);
  return snapshot;
}

type WorkerScript = string | URL;

type WorkerEntry =
  | { readonly kind: 'path'; readonly path: string }
  | { readonly kind: 'eval'; readonly source: string }
  | { readonly kind: 'data-url'; readonly href: string };

interface WorkerMessageEvent {
  readonly data: unknown;
}

type WorkerMessageHandler = (event: WorkerMessageEvent) => void;

interface WorkerThreadContext {
  readonly parentPort: WorkerPort;
  readonly workerData: unknown;
  readonly threadId: number;
}

// Node's model (`kHandle`): a Proxy forwards them, a guest's string property or method can't collide.
const kEnd = Symbol('kEnd');
const DEP0132 =
  'Passing a callback to worker.terminate() is deprecated. It returns a Promise instead.';

/** Node `lib/internal/worker.js`: what a thread tells of its modules goes on to the process's parent. */
function relayModuleReport(msg: unknown): void {
  const { send } = publicNodeProcess() as { send?: (message: object) => void };
  for (const kind of ['watch:require', 'watch:import']) {
    const files: unknown = (msg as Record<string, unknown> | null)?.[kind];
    if (Array.isArray(files)) send?.({ [kind]: files });
  }
}

export class Worker extends EventEmitter {
  static isMainThread = true;
  threadId: number;
  private readonly entry: WorkerEntry;
  private readonly workerData: unknown;
  private readonly env: Record<string, string>;
  private readonly processContext: NodeProcessContextSnapshot | null;
  private readonly ownerProcess: unknown;
  private readonly ownerBootstrap: ReturnType<typeof readActiveNodeProcessBootstrap>;
  /** Its events run in the async context it was made in. */
  readonly #frame = asyncContext.c;
  private readonly launch: WorkerLaunch;
  /** ADR-0011 phase 2: the thread in its own `kernel.spawnWorker` realm; `null` = the same-realm fallback. */
  private readonly kernelThread: KernelThread | null;
  private exited = false;
  private sameRealmContext: WorkerThreadContext | null = null;
  private sameRealmParentPort: WorkerPort | null = null;
  private sameRealmGlobalOnMessage: WorkerMessageHandler | null = null;
  private readonly pendingParentMessages: unknown[] = [];
  private readonly references: WorkerReferences;

  constructor(script: WorkerScript, opts: WorkerOptions = {}) {
    super();
    assertGuestAlive();
    this.ownerProcess = (globalThis as { process?: unknown }).process;
    this.ownerBootstrap = readActiveNodeProcessBootstrap();
    const entry = parseWorkerEntry(script, getProcessCwd(), opts.eval);
    if (isSandboxToolchainRealm()) threadRealms().assertAvailable?.();
    this.launch = resolveWorkerLaunch(opts);
    if (entry.kind === 'eval' && !this.launch.kernelBacked) {
      // TODO(backlog: runtime-js/worker-eval-data-url-entry)
      throw new NotImplementedError(
        'worker_threads.Worker.eval.same-realm',
        "an eval source's bindings are globals: it needs a realm of its own",
      );
    }
    // ADR-0594: a port it hands over refs Node's loop while listened to; rifty cannot count that.
    markUncountedSource();
    const processContext = snapshotNodeProcessContext();
    const env =
      opts.env == null ? { ...(processContext?.env ?? {}) } : snapshotWorkerEnvironment(opts.env);
    this.entry = entry;
    this.processContext = processContext;
    this.env = env;
    // Node pipes into its bootstrap process's streams, not a reassigned global.
    this.kernelThread = this.launch.kernelBacked
      ? new (threadRealms().Thread)(publicNodeProcess(), this.launch.capture, threadRealms().start)
      : null;
    this.threadId = allocateThreadId();
    try {
      // Node's workerData getter observes installed stdio and an allocated thread id.
      this.workerData = opts.workerData;
      this.kernelThread?.takeWorkerData(this.workerData, opts.transferList, environment());
    } catch (error) {
      this.kernelThread?.stdio.stdout.unpipe();
      this.kernelThread?.stdio.stderr.unpipe();
      throw error;
    }
    // ADR-0446: held from here (after every synchronous validation) to the end.
    this.references = attachWorkerReferences(this);
    // In this call: the creator may wait for the thread in `Atomics.wait` next (ADR-0647).
    if (this.kernelThread !== null && this.entry.kind !== 'data-url') this.start();
    else deferTask(() => this.start(), this.ownerProcess);
  }

  get stdout(): Readable {
    if (this.kernelThread === null) throw sameRealmStdio();
    return this.kernelThread.stdio.stdout;
  }

  get stderr(): Readable {
    if (this.kernelThread === null) throw sameRealmStdio();
    return this.kernelThread.stdio.stderr;
  }

  get stdin(): null {
    return null;
  }

  private start(): void {
    if (this.entry.kind === 'data-url') {
      // TODO(backlog: runtime-js/worker-eval-data-url-entry)
      this.fail(
        new NotImplementedError(
          'worker_threads.Worker.data-url',
          'data: URL Worker entries are not implemented',
        ),
      );
      return;
    }
    const script = this.entry.kind === 'eval' ? WORKER_EVAL : this.entry.path;
    const source = this.entry.kind === 'eval' ? this.entry.source : undefined;
    // ADR-0011 phase 2: a real Worker realm via kernel.spawnWorker, when capability + wiring permit.
    if (this.kernelThread !== null) {
      this.startViaKernel(this.kernelThread, script, source);
      return;
    }
    // ADR-0011 fallback: in-realm polyfill violates worker_threads' separate-
    // event-loop promise, so warn loudly (once per import) but don't throw —
    // conformance + integration paths still rely on same-realm propagation.
    warnSameRealmFallbackOnce();
    this.startSameRealm(script);
  }

  private startViaKernel(thread: KernelThread, script: string, source?: string): void {
    try {
      thread.start(
        {
          script,
          source,
          threadId: this.threadId,
          env: this.env,
          execArgv: this.launch.execArgv,
          process: this.processContext,
        },
        {
          online: () => deferTask(() => this.emitToOwner('online', []), this.ownerProcess),
          message: (msg, adopt) => this.emitWorkerMessage(msg, adopt),
          error: (wire) => this.threadFailed(wire),
          // Own microtask: the kernel's emit collects a listener throw and
          // rethrows it after 'exit'; unlistened, it must be uncaught first.
          peerError: (error) => deferTask(() => this.fail(error), this.ownerProcess),
          // a task of the owner's loop
          exit: (code) => {
            admitTask(() => this.finish(code), this.ownerProcess);
            // Refused, the process ending: no `'exit'`, as in Node, and nothing held.
            if (!this.exited) this.references.dispose();
          },
          over: () => {
            this.exited = true;
            this.references.dispose();
          },
        },
      );
    } catch (err) {
      deferTask(() => this.fail(err), this.ownerProcess);
    }
  }

  private startSameRealm(script: string): void {
    void this.startSameRealmAsync(script);
  }

  private async startSameRealmAsync(script: string): Promise<void> {
    try {
      const source = bytesToString(syncMirror().readFileBytesSync(script), 'utf8');
      // Not run unmeasured, as a child is not (`spawnViaSameRealm`).
      if (coverage.process !== undefined)
        throw new NotImplementedError(
          'NODE_V8_COVERAGE',
          'a same-realm thread runs in its parent realm and is not measured',
        );
      const parentPort = createWorkerPort((msg) => {
        assertCloneable(msg);
        this.emitWorkerMessage(msg);
      });
      const context: WorkerThreadContext = {
        parentPort,
        workerData: this.workerData,
        threadId: this.threadId,
      };
      this.sameRealmContext = context;
      this.sameRealmParentPort = parentPort;

      // Node: 'online' when the worker starts executing (the script body, now).
      this.emitToOwner('online', []);

      const previousGlobalOnMessage = readGlobalOnMessage();
      if (shouldLoadWithModuleLoader(script, source)) {
        const create = sameRealmLoader;
        if (create === undefined) {
          throw new NotImplementedError(
            'worker_threads.Worker.esm-loader',
            'same-realm ESM Worker loading requires module-loader registration',
          );
        }
        await withSameRealmWorkerContext(context, () =>
          create(syncMirror(), dirname(script)).import(script, script),
        );
      } else {
        const fn = new HostFunction(
          'parentPort',
          'workerData',
          `${source}\n//# sourceURL=${script}`,
        ) as (parentPort: unknown, workerData: unknown) => unknown;
        await withSameRealmWorkerContext(context, () =>
          Promise.resolve(fn(parentPort, this.workerData)),
        );
      }

      const nextGlobalOnMessage = readGlobalOnMessage();
      this.sameRealmGlobalOnMessage =
        nextGlobalOnMessage !== previousGlobalOnMessage ? nextGlobalOnMessage : null;
      this.flushSameRealmMessages();
      const keepsAlive =
        parentPort.listenerCount('message') > 0 ||
        parentPort.onmessage !== null ||
        this.sameRealmGlobalOnMessage !== null;
      if (!keepsAlive) this[kEnd](0);
    } catch (err) {
      // Node: an unlistened 'error' is an uncaught exception, never a rejection.
      deferTask(() => this.fail(err), this.ownerProcess);
    }
  }

  postMessage(msg: unknown, transferList?: unknown): void {
    if (this.kernelThread !== null) {
      // Node: after 'exit' the port is gone; neither the value nor the list is read.
      if (this.exited) return;
      try {
        this.kernelThread.post(msg, transferList);
      } catch (error) {
        if (isThreadRefusal(error)) this.references.refused(error);
        throw error;
      }
      this.references.reached();
      return;
    }
    assertCloneable(msg);
    const context = this.sameRealmContext;
    const parentPort = this.sameRealmParentPort;
    if (!context || !parentPort) {
      this.pendingParentMessages.push(msg);
      return;
    }
    withSameRealmWorkerContextSync(context, () => {
      this.deliverSameRealmMessage(parentPort, msg);
    });
  }

  /**
   * Node's body, in its order: `this.ref()`, a callback (DEP0132), exited: `undefined`, the stop,
   * then its own 'exit' listener. A running thread stops in the call (SIGKILL: no pthread code after
   * its creator freed N-API state); 'exit' 1 and the settle come from its end, none once the owner is
   * exiting (#754). No running thread: 'exit' now. Names this adds are symbol-keyed, as Node's.
   */
  terminate(callback?: unknown): Promise<number | undefined> {
    assertGuestAlive();
    this.references.reached();
    this.ref();
    if (typeof callback === 'function') {
      const process = publicNodeProcess() as { emitWarning(...args: string[]): void };
      process.emitWarning(DEP0132, 'DeprecationWarning', 'DEP0132');
      if (!this.exited) this.once('exit', (code: unknown) => callback(null, code));
    }
    if (this.exited) return settled(undefined);
    if (!this.kernelThread?.running) {
      this[kEnd](1, true);
      return settled(1);
    }
    this.kernelThread.kill();
    return new primordials.Promise<number | undefined>((resolve) => {
      this.once('exit', (code: unknown) => resolve(code as number));
    });
  }

  /** The thread is gone or never ran: stop what runs in this realm, 'exit' with `code` now. */
  private [kEnd](code: number, called = false): void {
    if (this.exited) return;
    if (this.kernelThread?.running) this.kernelThread.kill();
    // Node's MessagePort is a NodeEventTarget: closing it emits no 'removeListener'.
    if (this.sameRealmParentPort) retireEventEmitterListeners(this.sameRealmParentPort);
    this.sameRealmContext = null;
    this.sameRealmParentPort = null;
    this.sameRealmGlobalOnMessage = null;
    this.finish(code, called);
  }

  ref(): void {
    referenceWorker(this, 'ref');
  }

  unref(): void {
    referenceWorker(this, 'unref');
  }

  private emitWorkerMessage(msg: unknown, adopt?: () => void): void {
    this.references.reached();
    if (nodeStartupOptions().reportsModules === 'process') relayModuleReport(msg);
    admitTask(() => {
      adopt?.();
      this.emitToOwner('message', [msg]);
    }, this.ownerProcess);
  }

  private flushSameRealmMessages(): void {
    const context = this.sameRealmContext;
    const parentPort = this.sameRealmParentPort;
    if (!context || !parentPort || this.pendingParentMessages.length === 0) return;
    const pending = this.pendingParentMessages.splice(0);
    withSameRealmWorkerContextSync(context, () => {
      for (const msg of pending)
        runInFrame(null, this.deliverSameRealmMessage, this, [parentPort, msg]);
    });
  }

  private deliverSameRealmMessage(parentPort: WorkerPort, msg: unknown): void {
    const deliveredToParentPort =
      parentPort.listenerCount('message') > 0 || parentPort.onmessage !== null;
    if (deliveredToParentPort) {
      deliverToPort(parentPort, msg);
      return;
    }
    if (this.sameRealmGlobalOnMessage) {
      this.sameRealmGlobalOnMessage({ data: msg });
      return;
    }
    this.pendingParentMessages.push(msg);
  }

  /**
   * Node: 'error', then 'exit' 1 after the microtasks its handling queued. An
   * unlistened 'error' throws on as the owner's uncaught exception; 'exit' still
   * follows (releasing every hold) unless that exception ended the owner.
   */
  private fail(error: unknown): void {
    try {
      this.emitToOwner('error', [error]);
    } finally {
      // Ended by that very `'error'`, the process hears no `'exit'`, and nothing holds it.
      const end = (): void => {
        if (isNodeProcessExiting(this.ownerProcess)) this.references.dispose();
        else this[kEnd](1);
      };
      if (isNodeProcessExiting(this.ownerProcess)) end();
      else deferTask(end, this.ownerProcess);
    }
  }

  /** Node: the thread's fatal error ('exit' follows on the same port). */
  private threadFailed(wire: WorkerErrorWire): void {
    const error = deserializeWorkerError(wire);
    deferTask(() => {
      if (!this.exited) this.emitToOwner('error', [error]);
    }, this.ownerProcess);
  }

  private finish(code: number, called = false): void {
    if (this.exited) return;
    this.exited = true;
    this.references.dispose();
    this.kernelThread?.stdio.end();
    this.kernelThread?.endPorts();
    this.emitToOwner('exit', [code], called);
  }

  /** `called`: inside the program's own call, which may catch a listener's throw. */
  private emitToOwner(event: string, args: unknown[], called = false): boolean {
    const realm = globalThis as { process?: unknown };
    const previousProcess = realm.process;
    const previousBootstrap = readActiveNodeProcessBootstrap();
    realm.process = this.ownerProcess;
    setActiveNodeProcessBootstrap(
      this.ownerBootstrap?.process ?? null,
      this.ownerBootstrap?.federated ?? false,
    );
    const emit = (): boolean => {
      try {
        return this.emit(event, ...args);
      } catch (error) {
        // All but `'exit'` come by Node's port, whose listener throws on from a tick.
        if (event === 'exit' || !throwFromTick(error)) throw error;
        return true;
      }
    };
    try {
      return runInFrame(this.#frame, emit, undefined, [], called) as boolean;
    } finally {
      setActiveNodeProcessBootstrap(
        previousBootstrap?.process ?? null,
        previousBootstrap?.federated ?? false,
      );
      realm.process = previousProcess;
    }
  }
}

/** Settled with `value`, no guest-replaceable `Promise.resolve` read. */
const settled = async <T>(value: T): Promise<T> => value;

// Node: the main thread is 0 (`threadId` below), Workers 1, 2, …
let activeSameRealmContext: WorkerThreadContext | null = null;
let cachedProcessWorkerContext: WorkerThreadContext | null | undefined;

/** Same-realm warning once per import; tests reset it ({@link _resetFallbackWarnState}). */
let fallbackWarnFired = false;

function warnSameRealmFallbackOnce(): void {
  if (fallbackWarnFired) return;
  fallbackWarnFired = true;
  console.warn(
    '[rifty:worker_threads] Falling back to same-realm execution: ' +
      'kernel.spawnWorker capability not available ' +
      '(SAB IPC unsupported or kernelWorkerUrl not configured). ' +
      'workerData and parentPort still propagate, but this Worker shares ' +
      'the parent event loop — no real parallelism. ' +
      'To enable real Workers: ensure cross-origin isolation (SharedArrayBuffer) ' +
      'and call kernel.setKernelWorkerUrl(...) at host boot (ADR-0011 phase 2).',
  );
}

/** Test-only: reset the one-shot warn guard. Not public API. */
export function _resetFallbackWarnState(): void {
  fallbackWarnFired = false;
  activeSameRealmContext = null;
  cachedProcessWorkerContext = undefined;
}

/** Test-only: the next Worker gets Node's first id (1). Not public API. */
export function _resetThreadIdCounterForTests(): void {
  lastThreadIds.delete(nodeStartupOptions());
}

export const isMainThread = true;
export const parentPort: EventEmitter | null = null;
export const threadId = 0;
export const workerData: unknown = undefined;

// `internal/clone-marks.ts` (with the admission walk), Node's module surface. The same-realm fallback
// passes by reference: `createWorkerPort` runs `assertCloneable` both ways (Node's `DataCloneError`).
export { isMarkedAsUncloneable, isMarkedAsUntransferable, markAsUncloneable, markAsUntransferable };

function parseWorkerEntry(
  script: WorkerScript,
  cwd: string,
  evalScript: boolean | undefined,
): WorkerEntry {
  if (evalScript) {
    if (typeof script !== 'string') {
      const error = new TypeError(
        "The property 'options.eval' must be false when 'filename' is not a string. Received true",
      ) as TypeError & { code: string };
      error.code = 'ERR_INVALID_ARG_VALUE';
      throw error;
    }
    return { kind: 'eval', source: script };
  }
  if (typeof script === 'string') {
    if (!isAbsolute(script) && !/^\.\.?[\\/]/u.test(script)) throwWorkerPathError(script);
    return {
      kind: 'path',
      path: isAbsolute(script) ? normalizePath(script) : joinPath(cwd, script),
    };
  }
  if (!isNodeUrl(script)) {
    const error = new TypeError(
      'The "filename" argument must be of type string or an instance of URL',
    ) as TypeError & { code: string };
    error.code = 'ERR_INVALID_ARG_TYPE';
    throw error;
  }
  if (script.protocol === 'data:') return { kind: 'data-url', href: script.href };
  return { kind: 'path', path: fileURLToPathPosix(script) };
}

function throwWorkerPathError(script: string): never {
  const wrapHint = script.startsWith('file://')
    ? ' Wrap file:// URLs with `new URL`.'
    : script.startsWith('data:text/javascript')
      ? ' Wrap data: URLs with `new URL`.'
      : '';
  const error = new TypeError(
    `The worker script or module filename must be an absolute path or a relative path starting with './' or '../'.${wrapHint} Received "${script}"`,
  ) as TypeError & { code: string };
  error.code = 'ERR_WORKER_PATH';
  throw error;
}

function shouldLoadWithModuleLoader(script: string, source: string): boolean {
  return (
    script.endsWith('.mjs') || isTypeScriptFile(script) || /^\s*(?:import|export)\b/m.test(source)
  );
}

function readGlobalOnMessage(): WorkerMessageHandler | null {
  const candidate = (globalThis as { onmessage?: unknown }).onmessage;
  return typeof candidate === 'function' ? (candidate as WorkerMessageHandler) : null;
}

async function withSameRealmWorkerContext<T>(
  context: WorkerThreadContext,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = activeSameRealmContext;
  activeSameRealmContext = context;
  try {
    return await fn();
  } finally {
    activeSameRealmContext = previous;
  }
}

function withSameRealmWorkerContextSync<T>(context: WorkerThreadContext, fn: () => T): T {
  const previous = activeSameRealmContext;
  activeSameRealmContext = context;
  try {
    return fn();
  } finally {
    activeSameRealmContext = previous;
  }
}

function readProcessWorkerContext(): WorkerThreadContext | null {
  if (cachedProcessWorkerContext !== undefined) return cachedProcessWorkerContext;
  const proc = globalThis.process as unknown;
  const bootstrap = readNodeEntryBootstrapIfPresent();
  if (proc === undefined || bootstrap?.launch.kind !== 'worker-thread') {
    cachedProcessWorkerContext = null;
    return null;
  }
  const launch = bootstrap.launch;
  if (launch.ports !== undefined) threadRealms().ports?.adoptThreadPorts(launch.ports);
  const context: WorkerThreadContext = {
    parentPort: threadRealms().threadPort(proc, (port, msg) =>
      withSameRealmWorkerContextSync(context, () => deliverToPort(port, msg)),
    ),
    workerData: launch.workerData,
    threadId: launch.threadId,
  };
  cachedProcessWorkerContext = context;
  return context;
}

function activeWorkerContext(): WorkerThreadContext | null {
  return activeSameRealmContext ?? readProcessWorkerContext();
}

/** By program, from 1, as `environments`. */
const lastThreadIds = new WeakMap<object, number>();
function allocateThreadId(): number {
  const program = nodeStartupOptions();
  const id = (lastThreadIds.get(program) ?? 0) + 1;
  lastThreadIds.set(program, id);
  return id;
}

/** By program: without COI a realm runs one after another, in one process object. */
const environments = new WeakMap<object, Map<unknown, unknown>>();
/** `setEnvironmentData`'s entries: a thread starts with its creator's. */
function environment(): Map<unknown, unknown> {
  const program = nodeStartupOptions();
  let data = environments.get(program);
  if (data === undefined) {
    const launch = readNodeEntryBootstrapIfPresent()?.launch;
    data = (launch?.kind === 'worker-thread' && launch.environmentData) || new Map();
    environments.set(program, data);
  }
  return data;
}

/** Its `constructor` is the realm's wrapper once there is one, whatever the program puts on the global. */
const BroadcastChannelPrototype = globalThis.BroadcastChannel?.prototype;

export function createWorkerThreadsModule(ctor = Worker): Record<string, unknown> {
  const worker_threads: Record<string, unknown> = {
    Worker: ctor,
    MessagePort: globalThis.MessagePort,
    markAsUntransferable,
    isMarkedAsUntransferable,
    markAsUncloneable,
    setEnvironmentData(key: unknown, value: unknown): void {
      if (value === undefined) environment().delete(key);
      else environment().set(key, value);
    },
    getEnvironmentData: (key: unknown) => environment().get(key),
    receiveMessageOnPort(port: unknown) {
      const { ports } = threadRealms();
      if (ports === undefined) throw new NotImplementedError('worker_threads.receiveMessageOnPort');
      return ports.receiveMessageOnPort(port, activeWorkerContext()?.parentPort);
    },
  };

  // Read late: the realm's recorded constructor is installed pre-entry (ADR-0447).
  // Assignment still works as on Node's writable data property.
  const late = (name: string, get: () => unknown): PropertyDescriptor => ({
    enumerable: true,
    configurable: true,
    get,
    set(value: unknown) {
      Object.defineProperty(worker_threads, name, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    },
  });
  Object.defineProperties(worker_threads, {
    MessageChannel: late('MessageChannel', nodeMessageChannel),
    BroadcastChannel: late('BroadcastChannel', () => BroadcastChannelPrototype?.constructor),
    isMainThread: {
      enumerable: true,
      get: () => activeWorkerContext() === null,
    },
    parentPort: {
      enumerable: true,
      get: () => activeWorkerContext()?.parentPort ?? null,
    },
    threadId: {
      enumerable: true,
      get: () => activeWorkerContext()?.threadId ?? 0,
    },
    workerData: {
      enumerable: true,
      get: () => activeWorkerContext()?.workerData,
    },
  });
  return worker_threads;
}

export default createWorkerThreadsModule();
