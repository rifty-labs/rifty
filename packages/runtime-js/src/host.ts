import { type RuntimeFs, abortedBy, createRuntimeFs, deserializeRuntimeError } from './host-fs.ts';
import { type OwnerEnding, requestStop } from './host-fs.ts';
export type { RuntimeFs } from './host-fs.ts';
import type { RuntimeEvent } from './runtime-event.ts';
export type { RuntimeEvent } from './runtime-event.ts';
import { NotImplementedError, type PageMemory, pageMemoryForWorker } from '@riftydev/io';
import * as recovery from './host-fs-recovery.ts';
import {
  projectFsOperation,
  validateCommandInput,
  validateProjectOptions,
} from './host-project-inputs.ts';
import { decodeToolchainReady } from './host-toolchain-ready.ts';
import {
  exactInput,
  validateActivationState,
  validateInstallRequest,
  validateOpenRequest,
  validateRunBinRequest,
  validateSnapshotRequest,
  validateStartBinRequest,
} from './internal/toolchain-input.ts';
import {
  DEFAULT_STARTUP_TIMEOUT_MS,
  type RuntimeStartupOptions,
  captureRuntimeStartupOptions,
  runtimeWorkerName,
} from './internal/worker-startup-options.ts';
import type { NoCoiNpmFallback } from './ipc/no-coi-child-transport.ts';
import type {
  EvalResult,
  FsChange,
  FsOperation,
  FsRequest,
  FsResult,
  NoCoiCapability,
  ToolchainActivationState,
  ToolchainApplySnapshotRequest,
  ToolchainCommandInput,
  ToolchainCommandResult,
  ToolchainHostMessage,
  ToolchainInstallRequest,
  ToolchainOpenRequest,
  ToolchainProjectOptions,
  ToolchainRequest,
  ToolchainResult,
  ToolchainRunBinRequest,
  ToolchainStartBinRequest,
  ToolchainWorkerMessage,
  VmEngineName,
} from './protocol.ts';
import { SANDBOX_TOOLCHAIN_PROTOCOL as TOOLCHAIN_PROTOCOL } from './protocol.ts';

export interface RuntimeOptions {
  /** URL of the worker entry module. */
  readonly workerUrl: string;
  /** Optional pre-populated fixture for the in-Worker VFS (path → source). */
  readonly fixture?: Readonly<Record<string, string>>;
  /**
   * Programmatic vm override, delivered through the native Worker name before
   * boot/preload (ADR-0383). Absent preserves worker env/global/default selection.
   */
  readonly vmEngine?: VmEngineName;
  /** The guest sees min(host logical cores, this); default 4 (ADR-0629). Not for the toolchain. */
  readonly maxCpus?: number;
}

export type ToolchainRuntimeOptions = RuntimeOptions &
  RuntimeStartupOptions & {
    readonly httpRegistry?: string;
    readonly npmImageUrl?: string;
    readonly npmFallback?: NoCoiNpmFallback;
    readonly onPorts?: (ports: readonly number[]) => void;
  };

/** ADR-0019: seed Worker cwd before eval; omission preserves its current
 * process.cwd() (initially `/workspace`). */
export interface EvalOptions {
  readonly cwd?: string;
}

export interface RuntimeController {
  /** Console-oriented evaluation: prints the expression value; success returns value undefined. */
  eval(code: string, options?: EvalOptions): Promise<EvalResult>;
  /**
   * Worker-realm filesystem RPC (ADR-0131) — reads/writes the authoritative
   * VFS the guest's `node:fs` sees. See {@link RuntimeFs} for path semantics.
   */
  readonly fs: RuntimeFs;
  /** Send raw terminal stdin to the runtime Worker's `process.stdin`. */
  writeStdin(data: string | Uint8Array): void;
  /** Terminate and respawn the worker. */
  reset(): Promise<void>;
  dispose(): void;
  on(handler: (event: RuntimeEvent) => void): () => void;
  /** Write a file into the in-Worker VFS. Used for editor↔runtime sync (M10). */
  writeFile(path: string, content: string): void;
  readonly isReady: () => boolean;
}

export interface RuntimeToolchain {
  install(input: ToolchainInstallRequest): Promise<void>;
  open(input: ToolchainOpenRequest): Promise<void>;
  applySnapshot(input: ToolchainApplySnapshotRequest): Promise<void>;
  runBin(
    input: ToolchainRunBinRequest,
    onRetire?: () => Promise<void>,
  ): Promise<{ readonly exitCode: number }>;
  startBin(input: ToolchainStartBinRequest): Promise<{ readonly port: number }>;
}

export interface RuntimeCommandObserver {
  started(): void;
  stopping(): void; // the Worker answered a stop
  output(chunk: string, stream: 'stdout' | 'stderr'): void;
}

export interface RuntimeCommandCall {
  readonly result: Promise<ToolchainCommandResult>;
  stop(force?: true): void;
}

export interface ToolchainRuntimeController extends RuntimeController {
  connectChildProcesses(endpoint: string, port: MessagePort): void;
  /** After opening: install what runs a program as it lands; the startup deadline still binds it (ADR-0620). */
  installProgram(): void;
  /** `sendGate`: a caller's signal read only at the send (the SDK races the wait itself). */
  projectFs(options: ToolchainProjectOptions, sendGate?: AbortSignal): RuntimeFs;
  command(input: ToolchainCommandInput, observer: RuntimeCommandObserver): RuntimeCommandCall;
  readonly toolchain: RuntimeToolchain;
  readonly toolchainReady: Promise<'opfs' | 'memory'>;
  readonly toolchainVfs: { readonly backend: 'opfs' | 'memory'; readonly reason?: string };
  /** The owner's composition, from its ready message. */
  readonly toolchainCapabilities: readonly NoCoiCapability[];
  snapshotToolchainState(): ToolchainActivationState | null;
  snapshotResidentRequest(): ToolchainStartBinRequest | null;
  /** In memory storage: a resident was started here, and the page has not taken its files. */
  residentUnvouched(): boolean;
  restoreToolchainState(state: ToolchainActivationState): Promise<void>;
  /** As after `dispose()`, calls reject and refuse; the Worker runs on for `ending` only. */
  close(): void;
  /** What lets the Worker go. Its `flush` may be the last thing it does: then `ended` has the answer. */
  readonly ending: OwnerEnding;
}

interface PendingEval {
  resolve(result: EvalResult): void;
  reject(err: unknown): void;
}

type PendingRequest =
  | {
      readonly kind: 'fs';
      resolve(result: FsResult): void;
      reject(err: unknown): void;
    }
  | {
      readonly kind: 'toolchain';
      readonly operation: ToolchainRequest['op'];
      readonly observer?: RuntimeCommandObserver;
      resolve(result: ToolchainResult): void;
      reject(err: unknown): void;
    };

interface RuntimeError extends Error {
  code?: string;
  path?: string;
  feature?: string;
}

/** Host-side controller for the JS runtime Worker. Hides the message protocol. */
export function spawnRuntime(opts: RuntimeOptions): RuntimeController {
  return createRuntimeController(opts, false);
}

/** Runtime controller with the sandbox toolchain handshake/control plane. */
export function spawnToolchainRuntime(opts: ToolchainRuntimeOptions): ToolchainRuntimeController {
  return createRuntimeController(opts, true);
}

function createRuntimeController(opts: RuntimeOptions, toolchainMode: false): RuntimeController;
function createRuntimeController(
  opts: ToolchainRuntimeOptions,
  toolchainMode: true,
): ToolchainRuntimeController;
function createRuntimeController(
  opts: ToolchainRuntimeOptions,
  toolchainMode: boolean,
): RuntimeController | ToolchainRuntimeController {
  const startup = captureRuntimeStartupOptions(opts);
  // Its realms report 1 CPU (no-COI decision I7); a cap there would be ignored.
  if (toolchainMode && startup.maxCpus !== undefined)
    throw new TypeError('maxCpus does not apply to the no-COI toolchain: its realms report 1 CPU');
  const startupTimeoutMs = startup.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  const handlers = new Set<(event: RuntimeEvent) => void>();
  let worker: Worker | null = null;
  let closed = false; // close(): every caller sees the Worker gone
  let tellEnded!: (landed: boolean) => void;
  const ended = new Promise<boolean>((resolve) => {
    tellEnded = resolve;
  });
  let pageMemory: PageMemory | undefined;
  let childWorkerUrl = opts.workerUrl;
  let nextId = 1;
  let ready = false;
  const pending = new Map<number, PendingEval>();
  const pendingRequests = new Map<number, PendingRequest>();
  let toolchainBackend: 'opfs' | 'memory' | null = null;
  let toolchainReason: string | undefined;
  let toolchainCapabilities: readonly NoCoiCapability[] | undefined;
  let waitingCause: { readonly name: string; readonly message: string } | undefined;
  let toolchainReadySettled = false;
  let resolveToolchainReady: ((backend: 'opfs' | 'memory') => void) | undefined;
  let rejectToolchainReady: ((error: unknown) => void) | undefined;
  const toolchainReady = toolchainMode
    ? new Promise<'opfs' | 'memory'>((resolve, reject) => {
        resolveToolchainReady = resolve;
        rejectToolchainReady = reject;
      })
    : null;
  let toolchainHandshakeTimer: ReturnType<typeof setTimeout> | undefined;
  let startedAt = 0;
  let readyAt = 0;
  let activationState: ToolchainActivationState | null = null;
  let residentRequest: ToolchainStartBinRequest | null = null;
  /** Sent, not refused by a Worker that went on, files not taken: its program may have written. */
  let residentStarts = 0;
  const recordFsOperation = (operation: FsOperation, changed?: FsChange): void => {
    const known = activationState ?? recovery.recoveryStart(toolchainBackend);
    activationState = recovery.applyRecoveryFsOperation(known, operation, changed);
  };

  function toolchainHandshakeError(message: string): NotImplementedError {
    return new NotImplementedError('sandbox.toolchain.worker', message);
  }

  function settleToolchainReady(): void {
    if (!toolchainMode || toolchainReadySettled || !ready || toolchainBackend === null) return;
    toolchainReadySettled = true;
    readyAt = performance.now();
    if (toolchainHandshakeTimer !== undefined) clearTimeout(toolchainHandshakeTimer);
    emit({ type: 'progress', operation: 'boot', phase: 'toolchain-ready' });
    resolveToolchainReady?.(toolchainBackend);
  }

  function rejectToolchainHandshake(error: unknown): void {
    if (!toolchainMode || toolchainReadySettled) return;
    toolchainReadySettled = true;
    if (toolchainHandshakeTimer !== undefined) clearTimeout(toolchainHandshakeTimer);
    rejectToolchainReady?.(error);
  }

  function terminateToolchainPeer(error: RuntimeError): void {
    rejectPendingCalls(error);
    rejectToolchainHandshake(error);
    ready = false;
    if (worker !== null) {
      worker.terminate();
      worker = null;
    }
  }

  function emit(event: RuntimeEvent): void {
    for (const h of handlers) {
      try {
        h(event);
      } catch (err) {
        console.error('runtime listener threw', err);
      }
    }
  }

  function send(message: ToolchainHostMessage, through = false): void {
    if (!worker || (closed && !through)) throw new Error('Runtime is not running');
    // An eval queued before ready must carry its own snapshot.
    if (!ready && message.type === 'eval' && pageMemory !== undefined) {
      worker.postMessage({ ...message, pageMemory });
      return;
    }
    worker.postMessage(message);
  }

  function workerTerminatedError(message: string): RuntimeError {
    const err = new Error(message) as RuntimeError;
    err.name = 'WorkerTerminated';
    Object.assign(err, { effects: { applied: 'unknown', persistence: 'unknown' } });
    return err;
  }

  // Typed like the crash/reset rejections (the bare send() throw is name 'Error').
  function notRunning(): Promise<never> {
    const err = workerTerminatedError('Runtime is not running');
    err.code = 'RUNTIME_NOT_RUNNING';
    return Promise.reject(err);
  }

  function rejectPendingRequests(err: unknown): void {
    for (const p of pendingRequests.values()) {
      p.reject(err);
    }
    pendingRequests.clear();
  }

  function rejectPendingCalls(err: unknown): void {
    for (const call of pending.values()) {
      call.reject(err);
    }
    pending.clear();
    rejectPendingRequests(err);
  }

  function requestFs(request: FsRequest, through = false): Promise<FsResult> {
    if (!worker || (closed && !through)) return notRunning();
    const promise = new Promise<FsResult>((resolve, reject) => {
      pendingRequests.set(request.id, { kind: 'fs', resolve, reject });
    });
    try {
      send({ type: 'fs', request }, through);
    } catch (err) {
      pendingRequests.delete(request.id);
      return Promise.reject(err);
    }
    return promise;
  }

  function requestToolchain(
    request: ToolchainRequest,
    observer?: RuntimeCommandObserver,
  ): Promise<ToolchainResult> {
    if (!worker || closed) return notRunning();
    const promise = new Promise<ToolchainResult>((resolve, reject) => {
      pendingRequests.set(request.id, {
        kind: 'toolchain',
        operation: request.op,
        resolve,
        reject,
        observer,
      });
    });
    try {
      send({ type: 'toolchain', request });
    } catch (err) {
      pendingRequests.delete(request.id);
      return Promise.reject(err);
    }
    return promise;
  }

  const fs: RuntimeFs = createRuntimeFs(async (operation) => {
    const result = await requestFs({ ...operation, id: nextId++ });
    if (result.ok) recordFsOperation(operation, result.changed);
    return result;
  });

  function start(): void {
    if (toolchainMode) startedAt = performance.now();
    const name = runtimeWorkerName(startup);
    pageMemory = pageMemoryForWorker();
    if (toolchainMode) {
      const base =
        typeof document !== 'undefined'
          ? document.baseURI
          : typeof location !== 'undefined'
            ? location.href
            : undefined;
      childWorkerUrl = base === undefined ? opts.workerUrl : new URL(opts.workerUrl, base).href;
    }
    worker = new Worker(opts.workerUrl, {
      type: 'module',
      ...(name === undefined ? {} : { name }),
    });
    const peer = worker;
    waitingCause = undefined;
    queueMicrotask(() => {
      if (worker === peer) emit({ type: 'progress', operation: 'boot', phase: 'worker-spawned' });
    });
    peer.addEventListener('message', (event: MessageEvent<ToolchainWorkerMessage>) => {
      if (worker !== peer) return;
      const msg = event.data;
      switch (msg.type) {
        case 'progress': {
          if (msg.operation === 'boot') {
            if (toolchainReadySettled) break;
            if (msg.phase === 'waiting-for-storage-writer') waitingCause = msg.cause;
            if (msg.phase === 'storage-admitted') waitingCause = undefined;
          } else {
            const request = pendingRequests.get(msg.id);
            if (request?.kind !== 'toolchain' || request.operation !== 'apply-snapshot') break;
          }
          emit(msg);
          break;
        }
        case 'ready':
          // Dynamic imports can miss earlier messages (ADR-0383). This precedes
          // every request made through the ready controller on the same port.
          if (pageMemory !== undefined) peer.postMessage({ type: 'page-memory', pageMemory });
          ready = true;
          if (opts.fixture) send({ type: 'load-fixture', files: opts.fixture });
          emit({ type: 'ready' });
          settleToolchainReady();
          break;
        case 'toolchain-ready': {
          if (!toolchainMode) break;
          const decoded = decodeToolchainReady(msg);
          if (decoded === null) {
            terminateToolchainPeer(
              toolchainHandshakeError('toolchain Worker sent an invalid readiness frame'),
            );
            break;
          }
          if (opts.httpRegistry || opts.npmImageUrl)
            peer.postMessage({
              type: 'no-coi-http-registry',
              config: opts.httpRegistry,
              npmImageUrl: opts.npmImageUrl,
              npmFallback: opts.npmFallback,
            });
          toolchainBackend = decoded;
          toolchainReason = msg.vfsReason;
          toolchainCapabilities = msg.capabilities;
          settleToolchainReady();
          break;
        }
        case 'toolchain-terminal': {
          if (!toolchainMode) break;
          if (msg.activationState !== undefined) {
            const tell = (chunk: string) => emit({ type: 'stderr', chunk });
            const files = recovery.residentRecovery(msg.activationState, tell);
            if (files !== null) {
              activationState = files;
              residentStarts = 0;
            }
          }
          terminateToolchainPeer(
            msg.error === undefined
              ? workerTerminatedError('Toolchain Worker closed')
              : deserializeRuntimeError(msg.error),
          );
          emit(
            msg.exitCode === undefined
              ? { type: 'exit', reason: 'error' }
              : { type: 'exit', reason: 'exited', exitCode: msg.exitCode },
          );
          break;
        }
        case 'stdout':
          emit({ type: 'stdout', chunk: msg.chunk });
          break;
        case 'stderr':
          emit({ type: 'stderr', chunk: msg.chunk });
          break;
        case 'result': {
          const p = pending.get(msg.result.id);
          if (p) {
            pending.delete(msg.result.id);
            p.resolve(msg.result);
          }
          emit({ type: 'result', result: msg.result });
          break;
        }
        case 'fs-result': {
          if (msg.ended) tellEnded(msg.result.ok);
          const p = pendingRequests.get(msg.result.id);
          if (p?.kind === 'fs') {
            pendingRequests.delete(msg.result.id);
            p.resolve(msg.result);
          }
          break;
        }
        case 'toolchain-ports':
          if (!closed) opts.onPorts?.(msg.ports);
          break;
        case 'toolchain-command-started': {
          const entry = pendingRequests.get(msg.id);
          if (entry?.kind === 'toolchain') entry.observer?.started();
          break;
        }
        case 'toolchain-command-stopping': {
          const entry = pendingRequests.get(msg.id);
          if (entry?.kind === 'toolchain') entry.observer?.stopping();
          break;
        }
        case 'toolchain-command-output': {
          const entry = pendingRequests.get(msg.id);
          if (entry?.kind === 'toolchain') entry.observer?.output(msg.chunk, msg.stream);
          break;
        }
        case 'toolchain-result': {
          const p = pendingRequests.get(msg.result.id);
          if (p?.kind === 'toolchain') {
            const needsTermination =
              p.operation === 'command' &&
              msg.result.ok &&
              msg.result.value !== undefined &&
              'command' in msg.result.value &&
              msg.result.value.command.requiresTermination;
            if (!needsTermination) pendingRequests.delete(msg.result.id);
            p.resolve(msg.result);
          }
          break;
        }
        case 'diagnostic':
          emit({ type: 'diagnostic', payload: msg.payload });
          break;
        case 'pong':
          break;
      }
    });
    peer.addEventListener('error', (event: ErrorEvent) => {
      if (worker !== peer) return;
      // This controller owns the crash; do not rethrow it into the creator.
      event.preventDefault();
      // Every in-flight call rejects, with a stable `code` to branch on.
      const crash = Object.assign(new Error(`Worker crashed: ${event.message}`), {
        code: 'WORKER_CRASHED',
      });
      rejectPendingCalls(crash);
      rejectToolchainHandshake(
        toolchainHandshakeError(`toolchain Worker crashed during handshake: ${event.message}`),
      );
      emit({
        type: 'stderr',
        chunk: `[worker error] ${event.message}\n`,
      });
      emit({ type: 'exit', reason: 'error' });
      ready = false;
      if (worker) {
        worker.terminate();
        worker = null;
      }
    });
  }

  if (toolchainMode) {
    toolchainHandshakeTimer = setTimeout(() => {
      const error = toolchainHandshakeError(
        `toolchain Worker did not complete ${TOOLCHAIN_PROTOCOL} handshake within ${startupTimeoutMs}ms`,
      );
      if (waitingCause !== undefined)
        Object.assign(error, { code: 'ERR_STORAGE_OCCUPIED', cause: waitingCause });
      terminateToolchainPeer(error);
    }, startupTimeoutMs);
  }
  try {
    start();
  } catch (error) {
    if (toolchainHandshakeTimer !== undefined) clearTimeout(toolchainHandshakeTimer);
    throw error;
  }

  const controller: RuntimeController = {
    eval(code, options) {
      const id = nextId++;
      const promise = new Promise<EvalResult>((resolve, reject) => {
        pending.set(id, { resolve, reject });
      });
      const request = options?.cwd !== undefined ? { id, code, cwd: options.cwd } : { id, code };
      send({ type: 'eval', request });
      return promise;
    },
    fs,
    writeStdin(data) {
      send({ type: 'stdin', data });
    },
    async reset() {
      if (worker) {
        worker.terminate();
        for (const p of pending.values()) {
          p.resolve({
            id: -1,
            ok: false,
            error: { name: 'WorkerTerminated', message: 'Worker was reset' },
          });
        }
        pending.clear();
        rejectPendingRequests(workerTerminatedError('Worker was reset'));
        worker = null;
        ready = false;
        emit({ type: 'exit', reason: 'reset' });
      }
      start();
    },
    dispose() {
      if (worker) {
        worker.terminate();
        worker = null;
      }
      const terminated = workerTerminatedError('Worker was disposed');
      if (toolchainMode) rejectPendingCalls(terminated);
      else {
        rejectPendingRequests(terminated);
        pending.clear();
      }
      rejectToolchainHandshake(terminated);
      handlers.clear();
      ready = false;
    },
    on(handler) {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    writeFile(path, content) {
      send({ type: 'load-fixture', files: { [path]: content } });
    },
    isReady: () => ready,
  };
  if (!toolchainMode || toolchainReady === null) return controller;

  async function activateToolchain(
    op: 'install' | 'open' | 'apply-snapshot',
    input: ToolchainInstallRequest | ToolchainOpenRequest | ToolchainApplySnapshotRequest,
  ): Promise<void> {
    const id = nextId++;
    const request: ToolchainRequest =
      op === 'apply-snapshot'
        ? { id, op, input: validateSnapshotRequest(input as ToolchainApplySnapshotRequest) }
        : op === 'open'
          ? { id, op, input: validateOpenRequest(input) }
          : {
              id,
              op,
              input: validateInstallRequest(input as ToolchainInstallRequest, 'toolchain.install'),
            };
    await toolchainReady;
    const result = await requestToolchain(request);
    if (!result.ok) throw deserializeRuntimeError(result.error);
    const value = exactInput(result.value, ['activationState'], `toolchain ${op} response`);
    activationState = validateActivationState(
      value.activationState,
      `toolchain ${op} activation state`,
    );
  }
  const toolchain: RuntimeToolchain = {
    install: (input) => activateToolchain('install', input),
    open: (input) => activateToolchain('open', input),
    applySnapshot: (input) => activateToolchain('apply-snapshot', input),
    async runBin(input, onRetire) {
      const validated = validateRunBinRequest(input);
      await toolchainReady;
      const result = await requestToolchain({ id: nextId++, op: 'run-bin', input: validated });
      // The current reply has left pendingRequests. Settle every other call before recovery.
      const discard = () => {
        activationState = null;
        terminateToolchainPeer(
          workerTerminatedError('Toolchain Worker cannot restore process identity'),
        );
      };
      if (!result.ok) {
        if (result.requiresTermination === true) discard();
        throw deserializeRuntimeError(result.error);
      }
      const label = 'toolchain run-bin response';
      let exitCode: number;
      try {
        const retired = result.value !== undefined && Object.hasOwn(result.value, 'retire');
        const fields = retired ? ['exitCode', 'retire', 'activationState'] : ['exitCode'];
        const value = exactInput(result.value, fields, label);
        if (typeof value.exitCode !== 'number' || !Number.isInteger(value.exitCode))
          throw new Error('Invalid toolchain run-bin response');
        exitCode = value.exitCode;
        if (!retired) return { exitCode };
        if (value.retire !== true) throw new Error('Invalid toolchain run-bin retirement');
        const state = validateActivationState(value.activationState, 'run-bin recovery state');
        discard();
        activationState = state;
      } catch (error) {
        discard();
        throw error;
      }
      await onRetire?.();
      return { exitCode };
    },
    async startBin(input) {
      const validated = validateStartBinRequest(input);
      await toolchainReady;
      if (worker !== null) residentStarts += 1;
      const result = await requestToolchain({ id: nextId++, op: 'start-bin', input: validated });
      if (!result.ok) {
        residentStarts -= 1;
        throw deserializeRuntimeError(result.error);
      }
      const value = exactInput(result.value, ['port'], 'toolchain start-bin response');
      if (value.port !== validated.port) {
        throw new Error('Invalid toolchain start-bin response');
      }
      residentRequest = validated;
      return { port: validated.port };
    },
  };
  return {
    ...controller,
    connectChildProcesses(endpoint, port) {
      if (worker === null || closed) throw new Error('toolchain Worker is unavailable');
      worker.postMessage({ type: 'no-coi-child-fs-connect', endpoint, workerUrl: childWorkerUrl }, [
        port,
      ]);
    },
    installProgram() {
      // What the handshake left of the deadline. What the page waited for since, its service worker, is
      // none of the Worker's time: that wait may be longer than the whole deadline.
      const withinMs = Math.max(0, startupTimeoutMs - (readyAt - startedAt));
      if (worker !== null && !closed) send({ type: 'toolchain-program', withinMs });
    },
    async reset() {
      throw new NotImplementedError(
        'sandbox.toolchain.restart',
        'toolchain Worker restart is not available in build-only mode',
      );
    },
    toolchain,
    toolchainReady,
    projectFs(options, sendGate) {
      const project = validateProjectOptions(options);
      return createRuntimeFs(async (operation, signal) => {
        const scoped = projectFsOperation(operation, project.root);
        const id = nextId++;
        await toolchainReady;
        // Aborted while waiting: nothing is sent.
        const gate = signal ?? sendGate;
        if (gate?.aborted) throw abortedBy(gate);
        const result = await requestToolchain({
          id,
          op: 'project-fs',
          input: { project, request: { ...scoped, id } },
        });
        if (!result.ok) throw deserializeRuntimeError(result.error);
        if (result.value === undefined || !('fsResult' in result.value))
          throw new Error('Invalid project fs response');
        if (result.value.fsResult.ok) recordFsOperation(scoped, result.value.fsResult.changed);
        return result.value.fsResult;
      });
    },
    command(input, observer) {
      const validated = validateCommandInput(input);
      const id = nextId++;
      const result = requestToolchain({ id, op: 'command', input: validated }, observer).then(
        (reply) => {
          if (!reply.ok) throw deserializeRuntimeError(reply.error);
          if (reply.value === undefined || !('command' in reply.value))
            throw new Error('Invalid command response');
          if (reply.value.activationState !== undefined)
            activationState = validateActivationState(
              reply.value.activationState,
              'command recovery state',
            );
          return reply.value.command;
        },
      );
      return {
        result,
        stop(force) {
          send({ type: 'toolchain-command-stop', id, ...(force ? { force } : {}) });
        },
      };
    },
    get toolchainVfs() {
      if (toolchainBackend === null) throw new Error('Toolchain storage is not ready');
      return {
        backend: toolchainBackend,
        ...(toolchainReason === undefined ? {} : { reason: toolchainReason }),
      };
    },
    get toolchainCapabilities() {
      if (toolchainCapabilities === undefined) throw new Error('Toolchain is not ready');
      return toolchainCapabilities;
    },
    snapshotToolchainState: () => activationState && recovery.detachedRecovery(activationState),
    snapshotResidentRequest: () => residentRequest,
    residentUnvouched: () => toolchainBackend === 'memory' && residentStarts > 0,
    close() {
      rejectPendingCalls(workerTerminatedError('Worker was disposed'));
      closed = true;
      handlers.clear();
    },
    ending: {
      ...createRuntimeFs((operation) =>
        requestFs(
          { ...operation, ...(operation.op === 'flush' ? { last: true } : {}), id: nextId++ },
          true,
        ),
      ),
      // Behind the calls made before it: a project's file call waits the same readiness before it is sent.
      stopGuest: async (within) => {
        await toolchainReady;
        return requestStop(requestFs({ op: 'stop', within, id: nextId++ }, true));
      },
      ended,
    },
    async restoreToolchainState(state) {
      const validated = validateActivationState(state, 'toolchain restore activation state');
      const backend = await toolchainReady;
      const input =
        backend === 'opfs' && validated.vfsBackend === 'opfs'
          ? { ...validated, files: [] }
          : validated;
      const result = await requestToolchain({ id: nextId++, op: 'restore', input });
      if (!result.ok) throw deserializeRuntimeError(result.error);
      activationState = Object.freeze({ ...validated, vfsBackend: backend });
    },
  };
}
