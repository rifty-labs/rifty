import { realmRecord } from '@riftydev/io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getKernelDispatcher } from '../src/ipc/kernel-dispatcher.ts';
import { SabRing, createSabRing } from '../src/ipc/sab-ring.ts';
import { decodeReply, encodeRequest } from '../src/ipc/sync-rpc.ts';
import {
  DESCENDANT_SETTLEMENT_DEADLINE_MS,
  type ProcessIO,
  type ProcessListeningControl,
  ProcessManager,
  installProcessFederation,
  readRootProcessSnapshot,
} from '../src/process-manager.ts';
import { signalBit } from '../src/process-signals.ts';
import {
  KERNEL_PROCESS_SPEC_KEY,
  KERNEL_SYNC_CALL_KEY,
  publishKernelProcessSpec,
  publishKernelSyncApi,
} from '../src/shared-globals.ts';
import {
  type WorkerLike,
  clearKernelDispatcher,
  clearKernelWorkerUrl,
  clearWorkerFactoryForTests,
  setKernelWorkerUrl,
  setWorkerFactoryForTests,
} from '../src/spawn-worker.ts';
import {
  type WorkerOutputState,
  bindWorkerStdioOutput,
  sealWorkerOutput,
  workerOutputAttestation,
} from '../src/worker-stdio-drain.ts';
import { attestedExit } from './attested-exit.ts';

/** The engine's queue, which rifty reads once on load: its tasks go to `capture` while a test has one. */
const hostQueue = vi.hoisted(() => {
  const { queueMicrotask } = globalThis;
  const seam: { capture?: ((task: () => void) => void) | undefined } = {};
  globalThis.queueMicrotask = (task) => (seam.capture ?? queueMicrotask)(task);
  return seam;
});

function publishJsonKernelSyncApi(api: {
  readonly call: (method: string, payload: unknown) => unknown;
}): void {
  publishKernelSyncApi({
    ...api,
    callBinary() {
      throw new Error('process federation must stay on JSON call');
    },
  } as never);
}

class BoundaryWorker implements WorkerLike {
  readonly terminate = vi.fn();
  readonly posted: unknown[] = [];
  readonly #listeners = new Map<string, Set<(event: MessageEvent) => void>>();

  constructor(private readonly postFailure?: Error) {}

  postMessage(message: unknown): void {
    if (this.postFailure) throw this.postFailure;
    this.posted.push(message);
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    const listeners = this.#listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.#listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: (event: MessageEvent) => void): void {
    this.#listeners.get(type)?.delete(listener);
  }

  fire(type: string, data: unknown): void {
    const event = new MessageEvent(type, { data });
    for (const listener of [...(this.#listeners.get(type) ?? [])]) listener(event);
  }

  listenerTypes(): string[] {
    return [...this.#listeners].filter(([, set]) => set.size > 0).map(([type]) => type);
  }
}

interface BoundaryInit {
  readonly spec: {
    readonly syncRing: SharedArrayBuffer;
    readonly payloadCapacity: number;
    readonly outputState: WorkerOutputState;
    readonly stdio: {
      readonly ipc: MessagePort;
      readonly stdout: MessagePort;
      readonly stderr: MessagePort;
    };
  };
}

function initOf(worker: BoundaryWorker): BoundaryInit {
  return worker.posted[0] as BoundaryInit;
}

function bindDesiredWorkerStdioOutput(
  port: MessagePort,
  state: WorkerOutputState,
  output: 'stdout' | 'stderr',
  controlPort: MessagePort,
): ReturnType<typeof bindWorkerStdioOutput> {
  return (
    bindWorkerStdioOutput as unknown as (
      outputPort: MessagePort,
      outputState: WorkerOutputState,
      outputName: 'stdout' | 'stderr',
      orderPort: MessagePort,
    ) => ReturnType<typeof bindWorkerStdioOutput>
  )(port, state, output, controlPort);
}

function captureControls(worker: BoundaryWorker): unknown[] {
  const controls: unknown[] = [];
  const port = initOf(worker).spec.stdio.ipc;
  port.onmessage = (event) => controls.push(event.data);
  port.start();
  return controls;
}

function liveUntilKilled(io: ProcessIO): Promise<void> {
  return new Promise((resolve) =>
    io.signal.addEventListener('abort', () => resolve(), { once: true }),
  );
}

const discardOutput = { write(_bytes: Uint8Array): void {} };

function workerSpec(name = 'node'): Parameters<ProcessManager['spawnWorker']>[1] {
  return {
    entry: { kind: 'source', code: 'void 0;', sourceUrl: `/${name}.js` },
    argv: ['rifty', `/${name}.js`],
    env: {},
    cwd: '/workspace',
  };
}

async function processRpc(method: string, payload: unknown, callerPid: number) {
  const { sab, ring } = createSabRing({ payloadCapacity: 2_048 });
  const caller = SabRing.attach(sab, 2_048);
  const dispatcher = getKernelDispatcher();
  dispatcher.attach(ring, { callerPid });
  return callProcessRpc(caller, method, payload).finally(() => dispatcher.detach(ring));
}

async function callProcessRpc(caller: SabRing, method: string, payload: unknown) {
  caller.writeRequest(encodeRequest({ method, payload }));
  return decodeReply(await caller.waitReplyAsync(5_000));
}

function drainCapturedMicrotasks(tasks: (() => void)[]): unknown {
  let failure: unknown;
  while (tasks.length > 0) {
    const task = tasks.shift();
    if (task === undefined) continue;
    try {
      task();
    } catch (error) {
      failure =
        failure === undefined
          ? error
          : new AggregateError([failure, error], 'captured microtasks failed');
    }
  }
  return failure;
}

describe('ProcessManager owner-root process tree (ADR-0326)', () => {
  beforeEach(() => {
    setKernelWorkerUrl('https://example.invalid/kernel-worker.js');
  });

  afterEach(() => {
    Reflect.deleteProperty(realmRecord, KERNEL_PROCESS_SPEC_KEY);
    Reflect.deleteProperty(realmRecord, KERNEL_SYNC_CALL_KEY);
    Reflect.deleteProperty(realmRecord, '__riftyKernelSyncBinaryCall');
    clearWorkerFactoryForTests();
    clearKernelWorkerUrl();
    clearKernelDispatcher();
    vi.restoreAllMocks();
    hostQueue.capture = undefined;
  });

  it('takes one coherent PID/PPID snapshot and physically terminates a killed subtree once', () => {
    const manager = new ProcessManager();
    const parent = manager.spawn('nodemon', liveUntilKilled);
    const app = manager.spawn('node', liveUntilKilled, parent.pid);
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const nested = manager.spawnWorker('node', workerSpec('nested'), app.pid);

    const snapshot = manager
      .list()
      .map(({ pid, ppid, command }) => ({ pid, ppid, command }))
      .sort((left, right) => left.pid - right.pid);

    expect(snapshot).toEqual([
      { pid: parent.pid, ppid: 1, command: 'nodemon' },
      { pid: app.pid, ppid: parent.pid, command: 'node' },
      { pid: nested.pid, ppid: app.pid, command: 'node' },
    ]);

    const firstKill = parent.kill('SIGTERM');
    const duplicateKill = parent.kill('SIGTERM');

    expect(firstKill).toBe(true);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(app.signalCode).toBe('SIGTERM');
    expect(nested.signalCode).toBe('SIGTERM');
    expect(manager.list()).toEqual([]);
    expect(duplicateKill).toBe(false);
  });

  it('attempts the full owner-root teardown when a descendant listener throws', () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('nodemon', workerSpec('owner'));
    const throwingChild = manager.spawn('node', liveUntilKilled, owner.pid);
    const sibling = manager.spawn('helper', liveUntilKilled, owner.pid);
    const events: string[] = [];
    throwingChild.on('exit', () => {
      events.push('throwing-exit');
      throw new Error('injected descendant exit failure');
    });
    throwingChild.on('close', () => {
      events.push('throwing-close');
      throw new Error('injected descendant close failure');
    });
    sibling.on('exit', () => events.push('sibling-exit'));

    let failure: unknown;
    try {
      owner.kill('SIGTERM');
    } catch (error) {
      failure = error;
    }

    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors.map((error) => String(error))).toEqual([
      expect.stringMatching(/injected descendant exit failure/u),
      expect.stringMatching(/injected descendant close failure/u),
    ]);
    expect(events).toEqual(['throwing-exit', 'throwing-close', 'sibling-exit']);
    expect(throwingChild.signalCode).toBe('SIGTERM');
    expect(sibling.signalCode).toBe('SIGTERM');
    expect(owner.signalCode).toBe('SIGTERM');
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
    expect(owner.kill()).toBe(false);
  });

  it('retires a naturally exiting Worker owner after a descendant listener throws', () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('node', workerSpec('owner'));
    const child = manager.spawn('helper', liveUntilKilled, owner.pid);
    const events: string[] = [];
    child.on('exit', () => {
      throw new Error('injected natural-exit descendant failure');
    });
    owner.on('exit', (code, signal) => events.push(`exit:${String(code)}/${String(signal)}`));
    owner.on('close', (code, signal) => events.push(`close:${String(code)}/${String(signal)}`));
    const microtasks: (() => void)[] = [];
    hostQueue.capture = (task) => microtasks.push(task);

    expect(sealWorkerOutput(initOf(worker).spec.outputState)).toBe(true);
    expect(() =>
      worker.fire('message', attestedExit(worker, 0) as unknown as MessageEvent),
    ).not.toThrow();
    const failure = drainCapturedMicrotasks(microtasks);

    expect(String(failure)).toMatch(/injected natural-exit descendant failure/u);
    expect(events).toEqual(['exit:0/null', 'close:0/null']);
    expect(child.signalCode).toBe('SIGTERM');
    expect(owner.exitCode).toBe(0);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
  });

  it('settles a failed same-realm handler after its stderr listener throws', async () => {
    const microtasks: (() => void)[] = [];
    hostQueue.capture = (task) => microtasks.push(task);
    const manager = new ProcessManager();
    const child = manager.spawn('helper', async () => {
      throw new Error('injected handler failure');
    });
    const events: string[] = [];
    child.on('stderr', () => {
      throw new Error('injected stderr listener failure');
    });
    child.on('exit', (code, signal) => events.push(`exit:${String(code)}/${String(signal)}`));
    child.on('close', (code, signal) => events.push(`close:${String(code)}/${String(signal)}`));
    const handlerTask = microtasks.shift();
    if (handlerTask === undefined) throw new Error('missing same-realm handler task');

    let failure: unknown;
    try {
      await handlerTask();
    } catch (error) {
      failure = error;
    }

    expect(String(failure)).toMatch(/injected stderr listener failure/u);
    expect(events).toEqual(['exit:1/null', 'close:1/null']);
    expect(child.exitCode).toBe(1);
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
  });

  it('allocates a same-realm descendant in the owner-root PID ledger', async () => {
    const calls: Array<{ method: string; payload: unknown }> = [];
    const channel = new MessageChannel();
    publishKernelProcessSpec({
      pid: 7,
      ppid: 1,
      argv: ['rifty'],
      env: {},
      cwd: '/workspace',
      stdio: {
        stdout: discardOutput,
        stderr: discardOutput,
        stdin: channel.port1,
        ipc: channel.port1,
      },
    });
    publishJsonKernelSyncApi({
      call(method, payload) {
        calls.push({ method, payload });
        if (method === 'process.reserve') return 41;
        return null;
      },
    });
    const manager = new ProcessManager();

    const child = manager.spawn('ps', liveUntilKilled, 7, {
      cwd: '/workspace',
      federated: true,
    });

    expect(child.pid).toBe(41);
    expect(calls).toEqual([
      {
        method: 'process.reserve',
        payload: { command: 'ps', ppid: 7, cwd: '/workspace' },
      },
      { method: 'process.commit', payload: { pid: 41 } },
    ]);

    expect(child.kill('SIGTERM')).toBe(true);
    await vi.waitFor(() =>
      expect(calls.at(-1)).toEqual({
        method: 'process.settle',
        payload: { pid: 41, code: null, signal: 'SIGTERM' },
      }),
    );
    channel.port1.close();
    channel.port2.close();
  });

  it('reports the end of a host-managed Worker as its realm gone, not as a settle', async () => {
    const calls: Array<{ method: string; payload: unknown }> = [];
    publishJsonKernelSyncApi({
      call(method, payload) {
        calls.push({ method, payload });
        return method === 'process.reserve' ? 41 : null;
      },
    });
    const child = new ProcessManager().spawn('node', liveUntilKilled, 7, {
      cwd: '/workspace',
      federated: true,
      remoteControl: { context: {}, kill: () => true, signal: () => true },
    });

    expect(child.kill('SIGTERM')).toBe(true);
    await vi.waitFor(() =>
      expect(calls.at(-1)).toMatchObject({ method: 'process.peer-death', payload: { pid: 41 } }),
    );
  });

  it('rolls back a physical Worker synchronously when its federation commit is rejected', () => {
    const commitFailure = new Error('process.commit: PID 41 has no matching reservation');
    const calls: Array<{ method: string; payload: unknown }> = [];
    const worker = new BoundaryWorker();
    let outputState: WorkerOutputState | null = null;
    publishJsonKernelSyncApi({
      call(method, payload) {
        calls.push({ method, payload });
        if (method === 'process.reserve') return 41;
        if (method === 'process.commit') {
          outputState = initOf(worker).spec.outputState;
          Atomics.store(new Int32Array(outputState), 1, 1);
          throw commitFailure;
        }
        return null;
      },
    });
    const dispatcher = getKernelDispatcher();
    const detach = vi.spyOn(dispatcher, 'detach');
    const manager = new ProcessManager();
    setWorkerFactoryForTests(() => worker);

    expect(() =>
      manager.spawnWorker('node', workerSpec(), 7, {
        cwd: '/workspace',
        federated: true,
      }),
    ).toThrow(commitFailure);

    if (outputState === null) throw new Error('commit did not observe the Worker output state');
    Atomics.store(new Int32Array(outputState), 1, 0);
    Atomics.notify(new Int32Array(outputState), 1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(detach).toHaveBeenCalledTimes(1);
    expect(manager.list()).toEqual([]);
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
    expect(calls).toEqual([
      {
        method: 'process.reserve',
        payload: { command: 'node', ppid: 7, cwd: '/workspace' },
      },
      { method: 'process.commit', payload: { pid: 41 } },
      { method: 'process.abort', payload: { pid: 41 } },
    ]);
  });

  it('does not federate an unrelated manager spawn from realm identity alone', () => {
    const calls: string[] = [];
    const channel = new MessageChannel();
    publishKernelProcessSpec({
      pid: 7,
      ppid: 1,
      argv: ['rifty'],
      env: {},
      cwd: '/workspace',
      stdio: {
        stdout: discardOutput,
        stderr: discardOutput,
        stdin: channel.port1,
        ipc: channel.port1,
      },
    });
    publishJsonKernelSyncApi({
      call(method) {
        calls.push(method);
        return method === 'process.reserve' ? 41 : null;
      },
    });

    const child = new ProcessManager().spawn('owner-tool', liveUntilKilled);

    expect(child.pid).toBe(2);
    expect(calls).toEqual([]);
    child.kill();
    channel.port1.close();
    channel.port2.close();
  });

  it('settles a federated same-realm descendant that publishes its own exit code', async () => {
    const calls: Array<{ method: string; payload: unknown }> = [];
    publishJsonKernelSyncApi({
      call(method, payload) {
        calls.push({ method, payload });
        return method === 'process.reserve' ? 41 : null;
      },
    });
    let finishHandler!: () => void;
    const handlerDone = new Promise<void>((resolve) => {
      finishHandler = resolve;
    });
    const manager = new ProcessManager();
    const child = manager.spawn('git', () => handlerDone, 7, {
      cwd: '/workspace',
      federated: true,
    });

    child.exitCode = 127;
    child.emit('exit', 127, null);
    child.emit('close', 127, null);
    finishHandler();

    await vi.waitFor(() =>
      expect(calls).toContainEqual({
        method: 'process.settle',
        payload: { pid: 41, code: 127, signal: null },
      }),
    );
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
  });

  it('publishes a federated same-realm settle after close-listener microtasks', async () => {
    const events: string[] = [];
    publishJsonKernelSyncApi({
      call(method) {
        if (method === 'process.reserve') return 41;
        events.push(method);
        return null;
      },
    });
    let finishHandler!: () => void;
    const handlerDone = new Promise<void>((resolve) => {
      finishHandler = resolve;
    });
    const manager = new ProcessManager();
    const child = manager.spawn('helper', () => handlerDone, 7, {
      cwd: '/workspace',
      federated: true,
    });
    child.on('close', () => {
      events.push('close');
      queueMicrotask(() => events.push('close-microtask'));
    });
    events.length = 0;

    finishHandler();

    await vi.waitFor(() => expect(events).toContain('process.settle'));
    expect(events).toEqual(['close', 'close-microtask', 'process.settle']);
  });

  it('publishes a federated Worker settle only after close listeners and their microtasks', async () => {
    const events: string[] = [];
    publishJsonKernelSyncApi({
      call(method) {
        if (method === 'process.reserve') return 41;
        events.push(method);
        return null;
      },
    });
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const manager = new ProcessManager();
    const child = manager.spawnWorker('node', workerSpec('federated-close'), 7, {
      federated: true,
    });
    child.on('close', () => {
      events.push('close');
      queueMicrotask(() => events.push('close-microtask'));
    });
    events.length = 0;

    expect(sealWorkerOutput(initOf(worker).spec.outputState)).toBe(true);
    worker.fire('message', attestedExit(worker, 0) as unknown as MessageEvent);

    await vi.waitFor(() => expect(events).toContain('process.settle'));
    expect(events).toEqual(['close', 'close-microtask', 'process.settle']);
  });

  it('reads nested ps state from one exact owner-root snapshot RPC', () => {
    publishJsonKernelSyncApi({
      call(method, payload) {
        expect({ method, payload }).toEqual({ method: 'process.snapshot', payload: {} });
        return [
          { pid: 1, ppid: 0, command: 'rifty' },
          { pid: 8, ppid: 2, command: 'node' },
        ];
      },
    });

    expect(readRootProcessSnapshot()).toEqual([
      { pid: 1, ppid: 0, command: 'rifty' },
      { pid: 8, ppid: 2, command: 'node' },
    ]);
  });

  // Both travel by the 1 MiB ring: a longer line failed the start, two such rows every `ps`.
  it('keeps of a command line what pgrep -f reads of it, 128 KiB', () => {
    const line = `node ${'x'.repeat(1_400_000)}`;
    const reserved: unknown[] = [];
    publishJsonKernelSyncApi({
      call(method, payload) {
        reserved.push({ method, payload });
        return 8;
      },
    });
    const manager = new ProcessManager();
    manager.spawn(line, liveUntilKilled, 1, { cwd: '/workspace', federated: true });
    const command = line.slice(0, 131_072);
    expect(reserved[0]).toEqual({
      method: 'process.reserve',
      payload: { command, ppid: 1, cwd: '/workspace' },
    });
    expect(manager.snapshot()[1]).toEqual({ pid: 8, ppid: 1, command });
    manager.kill(8);
  });

  it('rejects requested federation before allocating without an upstream authority', () => {
    const manager = new ProcessManager();

    expect(() =>
      manager.spawn('node', liveUntilKilled, 7, {
        cwd: '/workspace',
        federated: true,
      }),
    ).toThrow(/federation.*without.*authority/i);
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
  });

  it('keeps an owner-root remote PID published and kill-idempotent until physical settle proof', async () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('nodemon', workerSpec('nodemon'));
    const controls = captureControls(worker);
    const pid = manager.reserveRemoteProcess('node', owner.pid, '/workspace', owner.pid);
    manager.commitRemoteProcess(pid, owner.pid);

    expect(manager.kill(pid, 'SIGTERM')).toBe(true);
    expect(manager.kill(pid, 'SIGTERM')).toBe(true);
    expect(manager.snapshot()).toContainEqual({ pid, ppid: owner.pid, command: 'node' });
    await vi.waitFor(() =>
      expect(controls).toEqual([{ kind: 'control:kill-tree', pid, signal: 'SIGTERM' }]),
    );

    manager.settleRemoteProcess(pid, owner.pid, null, 'SIGTERM');
    expect(manager.snapshot()).not.toContainEqual({ pid, ppid: owner.pid, command: 'node' });
    owner.kill();
  });

  // `ESRCH` promises the child's would-be parent the signal: only a word already sent keeps it.
  it('refuses a child with ESRCH only under a parent whose signal is on its way', async () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('npm', workerSpec('npm'));
    const controls = captureControls(worker);
    const start = (ppid: number): number => {
      const pid = manager.reserveRemoteProcess('sh', ppid, '/', owner.pid);
      manager.commitRemoteProcess(pid, owner.pid);
      return pid;
    };
    const refusal = (run: () => unknown): unknown => {
      try {
        return run();
      } catch (error) {
        return (error as { code?: unknown }).code ?? 'no code';
      }
    };
    const reserve = (ppid: number) =>
      refusal(() => manager.reserveRemoteProcess('node', ppid, '/', owner.pid));

    const outer = start(owner.pid);
    const inner = start(outer);
    const child = manager.reserveRemoteProcess('node', inner, '/', owner.pid);
    expect(manager.kill(outer, 'SIGINT')).toBe(true);
    await vi.waitFor(() =>
      expect(controls).toEqual(
        expect.arrayContaining(
          [outer, inner].map((pid) => ({ kind: 'control:kill-tree', pid, signal: 'SIGINT' })),
        ),
      ),
    );
    expect(reserve(outer)).toBe('ESRCH');
    expect(reserve(inner)).toBe('ESRCH');
    expect(refusal(() => manager.commitRemoteProcess(child, owner.pid))).toBe('ESRCH');

    // Gone from the table, never in it, another owner's: no signal will come.
    const gone = start(owner.pid);
    manager.settleRemoteProcess(gone, owner.pid, 0, null);
    const foreign = manager.spawn('other', liveUntilKilled);
    expect([gone, 999_999, foreign.pid].map(reserve)).toEqual(['no code', 'no code', 'no code']);
    foreign.kill();
    owner.kill();
  });

  it('returns false when a published remote PID has no physical Worker control route', () => {
    const manager = new ProcessManager();
    const owner = manager.spawn('same-realm-owner', liveUntilKilled);
    const pid = manager.reserveRemoteProcess('node', owner.pid, '/workspace', owner.pid);
    manager.commitRemoteProcess(pid, owner.pid);

    expect(manager.kill(pid, 'SIGTERM')).toBe(false);
    expect(manager.snapshot()).toContainEqual({
      pid,
      ppid: owner.pid,
      command: 'node',
    });

    manager.settleRemoteProcess(pid, owner.pid, null, 'SIGTERM');
    owner.kill();
  });

  it('keeps a killed physical owner output-open until its remote descendants settle', async () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('nodemon', { ...workerSpec('nodemon'), serve: true });
    if (owner.kind !== 'worker') throw new Error('expected Worker owner');
    const controls = captureControls(worker);
    const orderFrames: unknown[] = [];
    const userMessages: unknown[] = [];
    owner.ports.ipc.addEventListener('message', (event) => orderFrames.push(event.data));
    owner.ports.ipc.start();
    owner.on('message', (message) => userMessages.push(message));
    const pid = manager.reserveRemoteProcess('node', owner.pid, '/workspace', owner.pid);
    manager.commitRemoteProcess(pid, owner.pid);
    const output: string[] = [];
    owner.stdout().on('data', (chunk: unknown) => {
      output.push(new TextDecoder().decode(chunk as Uint8Array));
    });
    const stdout = bindDesiredWorkerStdioOutput(
      initOf(worker).spec.stdio.stdout,
      initOf(worker).spec.outputState,
      'stdout',
      initOf(worker).spec.stdio.ipc,
    );

    expect(owner.kill('SIGTERM')).toBe(true);
    await vi.waitFor(() =>
      expect(controls).toContainEqual({
        kind: 'control:kill-tree',
        pid,
        signal: 'SIGTERM',
      }),
    );
    expect(owner.signalCode).toBeNull();
    expect(worker.terminate).not.toHaveBeenCalled();
    expect(() => stdout.write(new TextEncoder().encode('descendant closed\n'))).not.toThrow();

    manager.settleRemoteProcess(pid, owner.pid, null, 'SIGTERM');

    await vi.waitFor(() => expect(owner.signalCode).toBe('SIGTERM'));
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(output.join('')).toBe('descendant closed\n');
    expect(orderFrames).toStrictEqual([
      {
        kind: 'control:stdio-order',
        stream: 'stdout',
        order: 0,
        attestation: workerOutputAttestation(initOf(worker).spec.outputState),
      },
    ]);
    expect(userMessages).toEqual([]);
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
  });

  it('cuts an unresponsive physical owner once the descendant proof misses its deadline', async () => {
    // The settlement proof travels INTO the owner realm as `control:kill-tree`,
    // so a guest that stopped reading its port (synchronous loop, long build)
    // can never produce it. Waiting forever would make `kill()` claim a death
    // that never happens and wedge the dev loop with the CPU pegged; the
    // ordered path gets a deadline, then the physical cut proceeds loudly.
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('nodemon', { ...workerSpec('nodemon'), serve: true });
    if (owner.kind !== 'worker') throw new Error('expected Worker owner');
    const stderr: string[] = [];
    owner.stderr().on('data', (chunk: unknown) => {
      stderr.push(new TextDecoder().decode(chunk as Uint8Array));
    });
    const pid = manager.reserveRemoteProcess('node', owner.pid, '/workspace', owner.pid);
    manager.commitRemoteProcess(pid, owner.pid);

    expect(owner.kill('SIGTERM')).toBe(true);
    expect(worker.terminate).not.toHaveBeenCalled();

    // No `settleRemoteProcess` ever arrives — the realm is not reading.
    await vi.waitFor(() => expect(owner.signalCode).toBe('SIGTERM'), {
      timeout: DESCENDANT_SETTLEMENT_DEADLINE_MS * 3,
    });

    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(stderr.join('')).toContain('descendant');
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
  });

  it('releases a killed physical owner barrier on exact descendant peer death', async () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('nodemon', { ...workerSpec('nodemon'), serve: true });
    installProcessFederation(manager);
    const init = initOf(worker);
    const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
    const reserved = await callProcessRpc(caller, 'process.reserve', {
      command: 'node',
      ppid: owner.pid,
      cwd: '/workspace',
    });
    const pid = Number(reserved.value);
    expect(await callProcessRpc(caller, 'process.commit', { pid })).toEqual({
      ok: true,
      value: null,
    });

    expect(owner.kill('SIGTERM')).toBe(true);
    expect(owner.signalCode).toBeNull();
    expect(
      await callProcessRpc(caller, 'process.peer-death', {
        pid,
        message: 'descendant peer closed',
      }),
    ).toEqual({ ok: true, value: null });

    await vi.waitFor(() => expect(owner.signalCode).toBe('SIGTERM'));
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
  });

  it('lets authenticated owner peer-close bypass an unresolved descendant barrier', async () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('nodemon', { ...workerSpec('nodemon'), serve: true });
    const pid = manager.reserveRemoteProcess('node', owner.pid, '/workspace', owner.pid);
    manager.commitRemoteProcess(pid, owner.pid);

    expect(owner.kill('SIGTERM')).toBe(true);
    expect(owner.signalCode).toBeNull();
    expect(sealWorkerOutput(initOf(worker).spec.outputState)).toBe(true);
    initOf(worker).spec.stdio.ipc.postMessage({ kind: 'control:peer-closing' });

    await vi.waitFor(() => expect(owner.signalCode).toBe('SIGTERM'));
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
  });

  it('routes descendant listening and peer-death removal with the attested PID', async () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('nodemon', workerSpec('nodemon'));
    if (owner.kind !== 'worker') throw new Error('expected Worker owner');
    const controls: ProcessListeningControl[] = [];
    owner.onListeningControl((control) => controls.push(control));
    installProcessFederation(manager);
    const init = initOf(worker);
    const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
    const reserved = await callProcessRpc(caller, 'process.reserve', {
      command: 'node',
      ppid: owner.pid,
      cwd: '/workspace',
    });
    const pid = Number(reserved.value);
    expect((await callProcessRpc(caller, 'process.commit', { pid })).ok).toBe(true);

    const listening = await callProcessRpc(caller, 'process.listening', {
      pid,
      ports: [3000],
      previewScope: 'nodemon-run',
    });
    expect(listening).toEqual({ ok: true, value: null });
    expect(controls).toEqual([{ pid, ports: [3000], previewScope: 'nodemon-run' }]);

    const peerDeath = await callProcessRpc(caller, 'process.peer-death', {
      pid,
      message: 'app Worker peer closed',
    });
    expect(peerDeath).toEqual({ ok: true, value: null });
    expect(controls).toEqual([
      { pid, ports: [3000], previewScope: 'nodemon-run' },
      { pid, ports: [] },
    ]);
    owner.kill();
  });

  it('leaves the child of an in-realm shell to its own end, which closes its port', async () => {
    // `sh -c 'node server.cjs'`: the shell runs in the owner's realm and settles first.
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('node', { ...workerSpec('node'), serve: true });
    if (owner.kind !== 'worker') throw new Error('expected Worker owner');
    const controls: ProcessListeningControl[] = [];
    owner.onListeningControl((control) => controls.push(control));
    installProcessFederation(manager);
    const init = initOf(worker);
    const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
    const spawn = async (command: string, ppid: number): Promise<number> => {
      const payload = { command, ppid, cwd: '/workspace' };
      const pid = Number((await callProcessRpc(caller, 'process.reserve', payload)).value);
      await callProcessRpc(caller, 'process.commit', { pid });
      return pid;
    };
    const shell = await spawn('sh', owner.pid);
    const pid = await spawn('node', shell);
    await callProcessRpc(caller, 'process.listening', { pid, ports: [3000], previewScope: 'run' });

    await callProcessRpc(caller, 'process.settle', { pid: shell, code: null, signal: 'SIGTERM' });
    expect(manager.signal(pid, null)).toBe('ok');
    await callProcessRpc(caller, 'process.settle', { pid, code: null, signal: 'SIGTERM' });
    expect(controls).toEqual([
      { pid, ports: [3000], previewScope: 'run' },
      { pid, ports: [] },
    ]);
    expect(manager.signal(pid, null)).toBe('ESRCH');
    owner.kill();
  });

  it('removes descendant listening before a normal remote settle retires its PID', async () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('nodemon', workerSpec('nodemon'));
    if (owner.kind !== 'worker') throw new Error('expected Worker owner');
    const controls: ProcessListeningControl[] = [];
    let publishedDuringRemoval = false;
    owner.onListeningControl((control) => {
      controls.push(control);
      if (control.ports.length === 0) {
        publishedDuringRemoval = manager.snapshot().some(({ pid }) => pid === control.pid);
      }
    });
    installProcessFederation(manager);
    const init = initOf(worker);
    const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
    const reserved = await callProcessRpc(caller, 'process.reserve', {
      command: 'node',
      ppid: owner.pid,
      cwd: '/workspace',
    });
    const pid = Number(reserved.value);
    expect((await callProcessRpc(caller, 'process.commit', { pid })).ok).toBe(true);
    expect(
      await callProcessRpc(caller, 'process.listening', {
        pid,
        ports: [3000],
        previewScope: 'nodemon-run',
      }),
    ).toEqual({ ok: true, value: null });

    expect(
      await callProcessRpc(caller, 'process.settle', {
        pid,
        code: 0,
        signal: null,
      }),
    ).toEqual({ ok: true, value: null });

    expect(controls).toEqual([
      { pid, ports: [3000], previewScope: 'nodemon-run' },
      { pid, ports: [] },
    ]);
    expect(publishedDuringRemoval).toBe(true);
    expect(manager.snapshot()).not.toContainEqual({ pid, ppid: owner.pid, command: 'node' });
    owner.kill();
  });

  it('takes the ports of a process that goes with its parent', async () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('node', workerSpec('node'));
    if (owner.kind !== 'worker') throw new Error('expected Worker owner');
    const controls: ProcessListeningControl[] = [];
    owner.onListeningControl((control) => controls.push(control));
    installProcessFederation(manager);
    const init = initOf(worker);
    const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
    const spawn = async (ppid: number): Promise<number> => {
      const payload = { command: 'node', ppid, cwd: '/workspace' };
      const pid = Number((await callProcessRpc(caller, 'process.reserve', payload)).value);
      await callProcessRpc(caller, 'process.commit', { pid });
      return pid;
    };
    const parent = await spawn(owner.pid);
    const pid = await spawn(parent);
    await callProcessRpc(caller, 'process.listening', { pid, ports: [3000], previewScope: 'run' });

    await callProcessRpc(caller, 'process.peer-death', { pid: parent, message: 'closed' });
    expect(manager.signal(pid, null)).toBe('ESRCH');
    expect(controls).toEqual([
      { pid, ports: [3000], previewScope: 'run' },
      { pid, ports: [] },
    ]);
    owner.kill();
  });

  it.each(['ends', 'closes without an answer'] as const)(
    'takes the ports of every process once, and reports no error, when their owner %s',
    async (how) => {
      const manager = new ProcessManager();
      const worker = new BoundaryWorker();
      setWorkerFactoryForTests(() => worker);
      const owner = manager.spawnWorker('npm', workerSpec('npm'));
      if (owner.kind !== 'worker') throw new Error('expected Worker owner');
      const controls: ProcessListeningControl[] = [];
      owner.onListeningControl((control) => controls.push(control));
      const closed = new Promise<void>((resolve) => owner.on('close', () => resolve()));
      installProcessFederation(manager);
      const init = initOf(worker);
      const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
      const listen = async (ppid: number, port: number): Promise<number> => {
        const payload = { command: 'node', ppid, cwd: '/workspace' };
        const pid = Number((await callProcessRpc(caller, 'process.reserve', payload)).value);
        await callProcessRpc(caller, 'process.commit', { pid });
        await callProcessRpc(caller, 'process.listening', {
          pid,
          ports: [port],
          previewScope: 'r',
        });
        return pid;
      };
      const api = await listen(owner.pid, 3001);
      const page = await listen(api, 5173);
      controls.length = 0;

      if (how === 'ends') owner.kill('SIGKILL');
      else init.spec.stdio.ipc.postMessage({ kind: 'control:peer-closing' });
      await closed;
      await new Promise((resolve) => setTimeout(resolve, 0)); // An error of the settlement is thrown here.
      expect(controls.sort((a, b) => Number(a.pid) - Number(b.pid))).toEqual([
        { pid: api, ports: [] },
        { pid: page, ports: [] },
      ]);
      expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
    },
  );

  it('closes the ports of a process once when their listener settles it again', async () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('node', workerSpec('node'));
    if (owner.kind !== 'worker') throw new Error('expected Worker owner');
    const settle = vi.spyOn(manager, 'settleRemoteProcess');
    let closed = 0;
    owner.onListeningControl(({ ports }) => {
      const [call] = settle.mock.calls;
      if (ports.length > 0 || call === undefined) return;
      closed += 1;
      if (closed < 5) manager.settleRemoteProcess(...call);
    });
    installProcessFederation(manager);
    const init = initOf(worker);
    const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
    const payload = { command: 'node', ppid: owner.pid, cwd: '/workspace' };
    const pid = Number((await callProcessRpc(caller, 'process.reserve', payload)).value);
    await callProcessRpc(caller, 'process.commit', { pid });
    await callProcessRpc(caller, 'process.listening', { pid, ports: [3000], previewScope: 'r' });
    const reply = await callProcessRpc(caller, 'process.settle', { pid, code: 0, signal: null });
    expect(reply).toEqual({ ok: true, value: null });
    expect(closed).toBe(1);
    owner.kill();
  });

  it.each(['settle', 'peer-death'] as const)(
    'has closed the ports of a process by the reply to its %s, before a successor takes one',
    async (terminal) => {
      const manager = new ProcessManager();
      const worker = new BoundaryWorker();
      setWorkerFactoryForTests(() => worker);
      const owner = manager.spawnWorker('node', workerSpec('node'));
      if (owner.kind !== 'worker') throw new Error('expected Worker owner');
      const controls: ProcessListeningControl[] = [];
      owner.onListeningControl((control) => controls.push(control));
      installProcessFederation(manager);
      const init = initOf(worker);
      const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
      const listen = async (): Promise<ProcessListeningControl> => {
        const payload = { command: 'node', ppid: owner.pid, cwd: '/workspace' };
        const pid = Number((await callProcessRpc(caller, 'process.reserve', payload)).value);
        await callProcessRpc(caller, 'process.commit', { pid });
        const listening = { pid, ports: [3000], previewScope: 'r' };
        await callProcessRpc(caller, 'process.listening', listening);
        return listening;
      };
      const first = await listen();
      const { pid } = first;
      await callProcessRpc(
        caller,
        `process.${terminal}`,
        terminal === 'settle' ? { pid, code: 0, signal: null } : { pid, message: 'closed' },
      );
      expect(controls).toEqual([first, { pid, ports: [] }]);
      const second = await listen();
      expect(controls).toEqual([first, { pid, ports: [] }, second]);
      owner.kill();
    },
  );

  it.each(['settle', 'peer-death'] as const)(
    'refuses the ports a process reports after its %s',
    async (terminal) => {
      const manager = new ProcessManager();
      const worker = new BoundaryWorker();
      setWorkerFactoryForTests(() => worker);
      const owner = manager.spawnWorker('nodemon', workerSpec('nodemon'));
      if (owner.kind !== 'worker') throw new Error('expected Worker owner');
      const controls: ProcessListeningControl[] = [];
      owner.onListeningControl((control) => controls.push(control));
      installProcessFederation(manager);
      const init = initOf(worker);
      const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
      const payload = { command: 'node', ppid: owner.pid, cwd: '/workspace' };
      const pid = Number((await callProcessRpc(caller, 'process.reserve', payload)).value);
      await callProcessRpc(caller, 'process.commit', { pid });
      const listening = { pid, ports: [3000], previewScope: 'first-run' };
      await callProcessRpc(caller, 'process.listening', listening);
      await callProcessRpc(
        caller,
        `process.${terminal}`,
        terminal === 'settle' ? { pid, code: 0, signal: null } : { pid, message: 'closed' },
      );

      const late = await callProcessRpc(caller, 'process.listening', listening);
      expect(late.ok).toBe(false);
      expect(late.error?.message).toContain(`PID ${pid} has no matching remote owner`);
      expect(controls).toEqual([listening, { pid, ports: [] }]);
      owner.kill();
    },
  );

  it.each(['settle', 'peer-death'] as const)(
    'releases the owner barrier when a %s listening-removal listener throws',
    async (terminal) => {
      const manager = new ProcessManager();
      const worker = new BoundaryWorker();
      setWorkerFactoryForTests(() => worker);
      const owner = manager.spawnWorker('nodemon', workerSpec('nodemon'));
      if (owner.kind !== 'worker') throw new Error('expected Worker owner');
      owner.onListeningControl((control) => {
        if (control.ports.length === 0) {
          throw new Error(`injected ${terminal} listening-removal failure`);
        }
      });
      installProcessFederation(manager);
      const init = initOf(worker);
      const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
      const reserved = await callProcessRpc(caller, 'process.reserve', {
        command: 'node',
        ppid: owner.pid,
        cwd: '/workspace',
      });
      const pid = Number(reserved.value);
      expect((await callProcessRpc(caller, 'process.commit', { pid })).ok).toBe(true);
      expect(
        await callProcessRpc(caller, 'process.listening', {
          pid,
          ports: [3000],
          previewScope: 'nodemon-run',
        }),
      ).toEqual({ ok: true, value: null });

      expect(owner.kill('SIGTERM')).toBe(true);
      expect(owner.signalCode).toBeNull();
      const reply = await callProcessRpc(
        caller,
        `process.${terminal}`,
        terminal === 'settle'
          ? { pid, code: 0, signal: null }
          : { pid, message: 'app Worker peer closed' },
      );

      expect(reply.ok).toBe(false);
      expect(reply.error?.message).toMatch(
        new RegExp(`injected ${terminal} listening-removal failure`, 'u'),
      );
      await vi.waitFor(() => expect(owner.signalCode).toBe('SIGTERM'));
      expect(worker.terminate).toHaveBeenCalledTimes(1);
      expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
    },
  );

  it.each(['settle', 'peer-death'] as const)(
    'does not let a silent higher PID %s tombstone an older listening PID',
    async (terminal) => {
      const manager = new ProcessManager();
      const worker = new BoundaryWorker();
      setWorkerFactoryForTests(() => worker);
      const owner = manager.spawnWorker('nodemon', workerSpec('nodemon'));
      if (owner.kind !== 'worker') throw new Error('expected Worker owner');
      const controls: ProcessListeningControl[] = [];
      owner.onListeningControl((control) => controls.push(control));
      installProcessFederation(manager);
      const init = initOf(worker);
      const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
      const reserve = async (): Promise<number> => {
        const reserved = await callProcessRpc(caller, 'process.reserve', {
          command: 'node',
          ppid: owner.pid,
          cwd: '/workspace',
        });
        const pid = Number(reserved.value);
        expect(await callProcessRpc(caller, 'process.commit', { pid })).toEqual({
          ok: true,
          value: null,
        });
        return pid;
      };
      const advertisedPid = await reserve();
      expect(
        await callProcessRpc(caller, 'process.listening', {
          pid: advertisedPid,
          ports: [3000],
          previewScope: 'older-run',
        }),
      ).toEqual({ ok: true, value: null });
      const silentPid = await reserve();

      const terminalReply =
        terminal === 'settle'
          ? await callProcessRpc(caller, 'process.settle', {
              pid: silentPid,
              code: 0,
              signal: null,
            })
          : await callProcessRpc(caller, 'process.peer-death', {
              pid: silentPid,
              message: 'silent descendant peer closed',
            });

      expect(terminalReply).toEqual({ ok: true, value: null });
      expect(controls).toEqual([{ pid: advertisedPid, ports: [3000], previewScope: 'older-run' }]);
      owner.kill();
    },
  );

  it('waits for every postorder kill route before cutting its physical owner', async () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('node', workerSpec('owner'));
    const controls = captureControls(worker);

    const child = manager.reserveRemoteProcess('node', owner.pid, '/workspace', owner.pid);
    manager.commitRemoteProcess(child, owner.pid);
    const grandchild = manager.reserveRemoteProcess('node', child, '/workspace', owner.pid);
    manager.commitRemoteProcess(grandchild, owner.pid);

    expect(owner.kill('SIGTERM')).toBe(true);
    expect(owner.kill('SIGTERM')).toBe(false);
    await vi.waitFor(() =>
      expect(controls).toEqual([
        { kind: 'control:kill-tree', pid: grandchild, signal: 'SIGTERM' },
        { kind: 'control:kill-tree', pid: child, signal: 'SIGTERM' },
      ]),
    );
    expect(manager.kill(grandchild, 'SIGTERM')).toBe(true);
    expect(manager.kill(child, 'SIGTERM')).toBe(true);
    expect(controls).toEqual([
      { kind: 'control:kill-tree', pid: grandchild, signal: 'SIGTERM' },
      { kind: 'control:kill-tree', pid: child, signal: 'SIGTERM' },
    ]);
    expect(owner.signalCode).toBeNull();
    expect(worker.terminate).not.toHaveBeenCalled();

    manager.settleRemoteProcess(child, owner.pid, null, 'SIGTERM');
    await Promise.resolve();
    expect(owner.signalCode).toBeNull();
    manager.settleRemoteProcess(grandchild, owner.pid, null, 'SIGTERM');

    await vi.waitFor(() => expect(owner.signalCode).toBe('SIGTERM'));
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('cancels admitted reservations and rejects late commit or reserve after owner kill', async () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('node', workerSpec('owner'));
    installProcessFederation(manager);
    const init = initOf(worker);
    const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
    const pending = Number(
      (
        await callProcessRpc(caller, 'process.reserve', {
          command: 'node',
          ppid: owner.pid,
          cwd: '/workspace',
        })
      ).value,
    );
    const committed = Number(
      (
        await callProcessRpc(caller, 'process.reserve', {
          command: 'node',
          ppid: owner.pid,
          cwd: '/workspace',
        })
      ).value,
    );
    expect(await callProcessRpc(caller, 'process.commit', { pid: committed })).toEqual({
      ok: true,
      value: null,
    });

    expect(owner.kill('SIGTERM')).toBe(true);
    expect(manager.hasPendingRemoteProcess(pending)).toBe(false);
    expect((await callProcessRpc(caller, 'process.commit', { pid: pending })).ok).toBe(false);
    expect(
      (
        await callProcessRpc(caller, 'process.reserve', {
          command: 'node',
          ppid: owner.pid,
          cwd: '/workspace',
        })
      ).ok,
    ).toBe(false);
    expect(owner.signalCode).toBeNull();

    expect(
      await callProcessRpc(caller, 'process.settle', {
        pid: committed,
        code: null,
        signal: 'SIGTERM',
      }),
    ).toEqual({ ok: true, value: null });
    await vi.waitFor(() => expect(owner.signalCode).toBe('SIGTERM'));
  });

  it('tells the kernel above what its listener takes, and that it has none', async () => {
    const masks: unknown[] = [];
    let pid = 6;
    publishJsonKernelSyncApi({
      call(method, payload) {
        if (method === 'process.caught-signals') masks.push((payload as { mask: number }).mask);
        return method === 'process.reserve' ? ++pid : null;
      },
    });
    const manager = new ProcessManager();
    const got: string[] = [];
    const start = () => {
      let io!: ProcessIO;
      const child = manager.spawn(
        'sh',
        (own) => {
          io = own;
          return new Promise<void>((resolve) =>
            own.signal.addEventListener('abort', () => resolve()),
          );
        },
        1,
        { federated: true },
      );
      return { child, listen: (on: boolean) => io.onSignal(on ? take : undefined, 'SIGINT') };
    };
    const take = (signal: string) => got.push(signal) > 0;
    const [quiet, back] = [start(), start()];
    await Promise.resolve();
    for (const on of [true, false]) quiet.listen(on);
    for (const on of [false, true]) back.listen(on);
    const int = signalBit('SIGINT');
    expect(masks).toEqual([int, 0, 0, int]);
    for (const { child } of [quiet, back]) child.signalTree('SIGINT');
    expect([quiet.child.signalCode, back.child.signalCode, got]).toEqual([
      'SIGINT',
      null,
      ['SIGINT'],
    ]);
    // It listens for SIGINT alone.
    back.child.signalTree('SIGTERM');
    expect([back.child.signalCode, got]).toEqual(['SIGTERM', ['SIGINT']]);
    await vi.waitFor(() => expect(manager.list()).toEqual([]));
  });

  it('fails loud but still retires a terminal owner whose upstream settle fails', async () => {
    publishJsonKernelSyncApi({
      call(method) {
        if (method === 'process.settle') throw new Error(`${method}: injected upstream failure`);
        return method === 'process.reserve' ? 7 : null;
      },
    });
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('node', workerSpec('owner'), 1, { federated: true });
    const events: string[] = [];
    owner.on('exit', (_code, signal) => events.push(`exit:${String(signal)}`));
    owner.on('close', (_code, signal) => events.push(`close:${String(signal)}`));
    const microtasks: (() => void)[] = [];
    hostQueue.capture = (task) => microtasks.push(task);
    expect(owner.kill()).toBe(true);
    const failure = drainCapturedMicrotasks(microtasks);

    expect(String(failure)).toMatch(/process\.settle.*injected upstream failure/u);
    expect(events).toEqual(['exit:SIGTERM', 'close:SIGTERM']);
    expect(owner.signalCode).toBe('SIGTERM');
    expect(manager.get(owner.pid)).toBeNull();
    expect(manager.list()).toEqual([]);
    expect(owner.kill()).toBe(false);
  });

  it('routes a worker-thread descendant through its exact trusted SAB attachment', async () => {
    const processWorker = new BoundaryWorker();
    const threadWorker = new BoundaryWorker();
    const workers = [processWorker, threadWorker];
    setWorkerFactoryForTests(() => workers.shift() ?? new BoundaryWorker());
    const manager = new ProcessManager();
    const process = manager.spawnWorker('node', workerSpec('process'));
    const thread = manager.spawnWorkerThread(workerSpec('thread'), {
      pid: process.pid,
      ppid: process.ppid,
    });
    installProcessFederation(manager);
    const threadInit = initOf(threadWorker);
    const threadControls = captureControls(threadWorker);
    const caller = SabRing.attach(threadInit.spec.syncRing, threadInit.spec.payloadCapacity);
    const reserved = await callProcessRpc(caller, 'process.reserve', {
      command: 'node',
      ppid: process.pid,
      cwd: '/workspace',
    });
    const childPid = Number(reserved.value);
    await callProcessRpc(caller, 'process.commit', { pid: childPid });

    expect(manager.kill(childPid)).toBe(true);
    expect(manager.snapshot()).toContainEqual({
      pid: childPid,
      ppid: process.pid,
      command: 'node',
    });
    await vi.waitFor(() =>
      expect(threadControls).toContainEqual({
        kind: 'control:kill-tree',
        pid: childPid,
        signal: 'SIGTERM',
      }),
    );
    expect(thread.kill()).toBe(true);
    expect(
      await callProcessRpc(caller, 'process.settle', {
        pid: childPid,
        code: null,
        signal: 'SIGTERM',
      }),
    ).toEqual({ ok: true, value: null });
    await vi.waitFor(() =>
      expect(manager.snapshot()).not.toContainEqual({
        pid: childPid,
        ppid: process.pid,
        command: 'node',
      }),
    );
    process.kill();
  });

  it('terminates one hidden worker thread without killing its process siblings', () => {
    const processWorker = new BoundaryWorker();
    const childWorker = new BoundaryWorker();
    const targetThreadWorker = new BoundaryWorker();
    const siblingThreadWorker = new BoundaryWorker();
    const workers = [processWorker, childWorker, targetThreadWorker, siblingThreadWorker];
    setWorkerFactoryForTests(() => workers.shift() ?? new BoundaryWorker());
    const manager = new ProcessManager();
    const process = manager.spawnWorker('node', workerSpec('process'));
    const child = manager.spawnWorker('node', workerSpec('child'), process.pid);
    const identity = { pid: process.pid, ppid: process.ppid };
    const targetThread = manager.spawnWorkerThread(workerSpec('target-thread'), identity);
    manager.spawnWorkerThread(workerSpec('sibling-thread'), identity);

    expect(manager.snapshot()).toEqual([
      { pid: 1, ppid: 0, command: 'rifty' },
      { pid: process.pid, ppid: 1, command: 'node' },
      { pid: child.pid, ppid: process.pid, command: 'node' },
    ]);
    expect(targetThread.kill('SIGTERM')).toBe(true);
    expect(targetThreadWorker.terminate).toHaveBeenCalledTimes(1);
    expect(processWorker.terminate).not.toHaveBeenCalled();
    expect(childWorker.terminate).not.toHaveBeenCalled();
    expect(siblingThreadWorker.terminate).not.toHaveBeenCalled();
    expect(manager.list()).toEqual([process, child]);

    expect(process.kill('SIGTERM')).toBe(true);
    expect(processWorker.terminate).toHaveBeenCalledTimes(1);
    expect(childWorker.terminate).toHaveBeenCalledTimes(1);
    expect(siblingThreadWorker.terminate).toHaveBeenCalledTimes(1);
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
  });

  it.each([
    {
      terminal: 'control:self-exit',
      trigger(port: MessagePort) {
        port.dispatchEvent(
          new MessageEvent('message', { data: { kind: 'control:self-exit', code: 7 } }),
        );
      },
    },
  ])('drains admitted stdout before $terminal settles the Worker', async ({ trigger }) => {
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const manager = new ProcessManager();
    const child = manager.spawnWorker('node', workerSpec('late-stdout'));
    if (child.kind !== 'worker') throw new Error('expected worker handle');
    const chunks: string[] = [];
    child.stdout().on('data', (chunk: unknown) => {
      chunks.push(new TextDecoder().decode(chunk as Uint8Array));
    });

    const stdio = initOf(worker).spec.stdio;
    bindDesiredWorkerStdioOutput(
      stdio.stdout,
      initOf(worker).spec.outputState,
      'stdout',
      stdio.ipc,
    ).write(new TextEncoder().encode('late\n'));
    trigger(child.ports.ipc);
    await vi.waitFor(() => expect(child.exitCode).toBe(7));
    expect(chunks.join('')).toBe('late\n');
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
    // The child's `exit()` blocks after this frame (`awaitTermination`): the parent alone ends it.
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('terminates a Worker whose control:self-exit is its last frame when the output cut fails', async () => {
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const manager = new ProcessManager();
    const child = manager.spawnWorker('node', workerSpec('broken-output'));
    if (child.kind !== 'worker') throw new Error('expected worker handle');
    // Output state word 0 (phase) out of range: the parent's cut throws, its protocol failure ends it.
    new Int32Array(initOf(worker).spec.outputState)[0] = 9;
    child.ports.ipc.dispatchEvent(
      new MessageEvent('message', { data: { kind: 'control:self-exit', code: 7 } }),
    );
    await vi.waitFor(() => expect(worker.terminate).toHaveBeenCalledTimes(1));
    expect(child.exitCode).toBe(1);
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
  });

  it('terminates once when control:self-exit follows an accepted signal', async () => {
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const manager = new ProcessManager();
    const child = manager.spawnWorker('node', workerSpec('signalled'));
    if (child.kind !== 'worker') throw new Error('expected worker handle');
    expect(child.kill('SIGTERM')).toBe(true);
    child.ports.ipc.dispatchEvent(
      new MessageEvent('message', { data: { kind: 'control:self-exit', code: 7 } }),
    );
    await vi.waitFor(() => expect(child.signalCode).toBe('SIGTERM'));
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]);
  });

  it('keeps remote descendants published until a killed physical owner receives settle proof', async () => {
    const manager = new ProcessManager();
    setWorkerFactoryForTests(() => new BoundaryWorker());
    const owner = manager.spawnWorker('nodemon', workerSpec('nodemon'));
    const pid = manager.reserveRemoteProcess('node', owner.pid, '/workspace', owner.pid);
    manager.commitRemoteProcess(pid, owner.pid);

    expect(owner.kill()).toBe(true);
    expect(manager.snapshot()).toContainEqual({ pid, ppid: owner.pid, command: 'node' });
    manager.settleRemoteProcess(pid, owner.pid, null, 'SIGTERM');

    await vi.waitFor(() =>
      expect(manager.snapshot()).toEqual([{ pid: 1, ppid: 0, command: 'rifty' }]),
    );
  });

  it('aborts a failed Worker reservation without publication or PID reuse', () => {
    const manager = new ProcessManager();
    const initFailure = new DOMException('init clone failed', 'DataCloneError');
    const failedWorker = new BoundaryWorker(initFailure);
    setWorkerFactoryForTests(() => failedWorker);

    expect(() => manager.spawnWorker('node', workerSpec('failed'))).toThrow(initFailure);
    expect(manager.list()).toEqual([]);
    expect(failedWorker.terminate).toHaveBeenCalledTimes(1);

    const liveWorker = new BoundaryWorker();
    setWorkerFactoryForTests(() => liveWorker);
    const next = manager.spawnWorker('node', workerSpec('next'));

    expect(next.pid).toBe(3);
    expect(manager.list()).toEqual([next]);
    next.kill();
  });

  it('rejects a reserved descendant when its owner dies before commit', () => {
    const manager = new ProcessManager();
    const worker = new BoundaryWorker();
    setWorkerFactoryForTests(() => worker);
    const owner = manager.spawnWorker('nodemon', { ...workerSpec('nodemon'), serve: true });
    const childPid = manager.reserveRemoteProcess('node', owner.pid, '/workspace', owner.pid);

    expect(owner.kill('SIGTERM')).toBe(true);
    expect(() => manager.commitRemoteProcess(childPid, owner.pid)).toThrow(
      `process.commit: PID ${String(childPid)} has no matching reservation`,
    );
    expect(manager.hasPendingRemoteProcess(childPid)).toBe(false);
    expect(manager.list()).toEqual([]);
  });

  it.each(['process.peer-death', 'process.settle'] as const)(
    'frees the PID of a child still starting when its parent ends by %s',
    async (method) => {
      const manager = new ProcessManager();
      const worker = new BoundaryWorker();
      setWorkerFactoryForTests(() => worker);
      const owner = manager.spawnWorker('node', { ...workerSpec('node'), serve: true });
      installProcessFederation(manager);
      const init = initOf(worker);
      const caller = SabRing.attach(init.spec.syncRing, init.spec.payloadCapacity);
      const reserve = async (ppid: number): Promise<number> => {
        const payload = { command: 'node', ppid, cwd: '/workspace' };
        return Number((await callProcessRpc(caller, 'process.reserve', payload)).value);
      };
      const parent = await reserve(owner.pid);
      await callProcessRpc(caller, 'process.commit', { pid: parent });
      const starting = await reserve(parent);
      const sibling = await reserve(owner.pid);
      expect(manager.signal(starting, null)).toBe('ok');

      // Nobody aborts the reservation: a parent that ended can no longer have a child committed.
      const end =
        method === 'process.settle'
          ? { pid: parent, code: null, signal: 'SIGKILL' }
          : { pid: parent, message: 'realm gone' };
      expect((await callProcessRpc(caller, method, end)).ok).toBe(true);

      expect(manager.signal(starting, null)).toBe('ESRCH');
      expect((await callProcessRpc(caller, 'process.commit', { pid: starting })).ok).toBe(false);
      expect(manager.signal(sibling, null)).toBe('ok');
      owner.kill();
    },
  );

  it('returns a whole old or whole replacement table when snapshot races restart', async () => {
    const manager = new ProcessManager();
    const supervisor = manager.spawn('nodemon', liveUntilKilled);
    const oldApp = manager.spawn('node', liveUntilKilled, supervisor.pid);
    let replacement: ReturnType<ProcessManager['spawn']> | null = null;

    queueMicrotask(() => {
      oldApp.kill('SIGUSR2');
      replacement = manager.spawn('node', liveUntilKilled, supervisor.pid);
    });
    const racingSnapshot = manager
      .list()
      .map(({ pid, ppid, command }) => ({ pid, ppid, command }))
      .sort((left, right) => left.pid - right.pid);
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (replacement === null) throw new Error('replacement microtask did not run');
    const replacementHandle = replacement as ReturnType<ProcessManager['spawn']>;
    const settledSnapshot = manager
      .list()
      .map(({ pid, ppid, command }) => ({ pid, ppid, command }))
      .sort((left, right) => left.pid - right.pid);

    expect(racingSnapshot).toEqual([
      { pid: supervisor.pid, ppid: 1, command: 'nodemon' },
      { pid: oldApp.pid, ppid: supervisor.pid, command: 'node' },
    ]);
    expect(settledSnapshot).toEqual([
      { pid: supervisor.pid, ppid: 1, command: 'nodemon' },
      { pid: replacementHandle.pid, ppid: supervisor.pid, command: 'node' },
    ]);
    expect(replacementHandle.pid).toBeGreaterThan(oldApp.pid);

    replacementHandle.kill();
    supervisor.kill();
  });
});
