/**
 * `restart()` and `stopResident()` wait, bounded, for the old Worker's writes to reach disk before
 * disposing it.
 * `Worker` is the browser boundary and `setTimeout` the page clock (supplied: OS boundary);
 * everything between them and the caller is the product. Real-clock row: tests/no-coi.
 */
import {
  SANDBOX_TOOLCHAIN_PROTOCOL,
  type ToolchainHostMessage,
  type ToolchainWorkerMessage,
} from '@riftydev/runtime-js/internal';
import { SW_PING } from '@riftydev/service-worker';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ToolchainSandbox, createSandbox } from './index.ts';
import { RESTART_FLUSH_TIMEOUT_MS, RESTART_LIVENESS_TIMEOUT_MS } from './sandbox-restart.ts';

type Backend = 'opfs' | 'memory';

class BoundaryWorker {
  static instances: BoundaryWorker[] = [];
  static backend: Backend = 'opfs';
  readonly listeners: Record<string, ((event: unknown) => void)[]> = { message: [], error: [] };
  readonly sent: ToolchainHostMessage[] = [];
  terminated = false;
  constructor() {
    BoundaryWorker.instances.push(this);
  }
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners[type]?.push(listener);
  }
  postMessage(message: ToolchainHostMessage): void {
    this.sent.push(structuredClone(message));
  }
  terminate(): void {
    this.terminated = true;
  }
  emit(data: ToolchainWorkerMessage): void {
    for (const listener of this.listeners.message ?? []) listener({ data });
  }
  ready(): void {
    this.emit({ type: 'ready' });
    this.emit({
      type: 'toolchain-ready',
      protocol: SANDBOX_TOOLCHAIN_PROTOCOL,
      vfsBackend: BoundaryWorker.backend,
    });
  }
  /** fs ops sent so far, in order. */
  fsOps(): string[] {
    return this.sent.flatMap((m) => (m.type === 'fs' ? [m.request.op] : []));
  }
  answer(op: string, result: { ok: true; value?: unknown } | { ok: false; error: unknown }): void {
    const message = this.sent.findLast((m) => m.type === 'fs' && m.request.op === op);
    if (message?.type !== 'fs') throw new Error(`no ${op} request`);
    this.emit({ type: 'fs-result', result: { id: message.request.id, ...result } as never });
  }
}

const DIR = { isFile: false, isDirectory: true, isSymbolicLink: false, size: 0, mode: 0o40755 };
const FLUSHED = { ok: true, value: { applied: 'yes', persistence: 'flushed' } } as const;
const BUSY = {
  ok: false,
  error: { name: 'SandboxToolchainBusyError', message: 'runtime fs cannot enter' },
} as const;

beforeEach(() => {
  BoundaryWorker.instances = [];
  BoundaryWorker.backend = 'opfs';
  vi.stubGlobal('Worker', BoundaryWorker);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const idle = () => new Promise((resolve) => setImmediate(resolve));
const worker = (index: number) => {
  const found = BoundaryWorker.instances[index];
  if (found === undefined) throw new Error(`no Worker ${index}`);
  return found;
};

async function open(): Promise<ToolchainSandbox> {
  const opening = createSandbox({
    requireCrossOriginIsolation: false,
    skipServiceWorker: true,
    toolchain: { workerUrl: '/toolchain-worker.js' },
  });
  worker(0).ready();
  return await opening;
}

/** The replacement Worker opens; the restart resolves with its report. */
async function replaced(index: number, restarting: ReturnType<ToolchainSandbox['restart']>) {
  await idle();
  expect(worker(index - 1).terminated).toBe(true);
  worker(index).ready();
  return await restarting;
}

/** The new Worker serves the sandbox: a call reaches it and its answer comes back. */
async function serves(sandbox: ToolchainSandbox, index: number): Promise<void> {
  const stat = sandbox.fs.stat('/');
  await idle();
  worker(index).answer('stat', { ok: true, value: DIR });
  await expect(stat).resolves.toMatchObject({ isDirectory: true });
}

// One chokepoint: stopResident() (ADR-0377 correction 2026-12-26) runs restart()'s rows.
const replacements = [
  ['restart()', (sandbox: ToolchainSandbox) => sandbox.restart({ preview: { src: '' } })],
  ['stopResident()', (sandbox: ToolchainSandbox) => sandbox.stopResident()],
] as const;

describe.each(replacements)('%s storage wait (OPFS)', (_name, replace) => {
  it('disposes the old Worker only after its flush lands', async () => {
    const sandbox = await open();
    const restarting = replace(sandbox);
    await idle();
    expect(worker(0).fsOps()).toEqual(['stat']);
    worker(0).answer('stat', { ok: true, value: DIR });
    await idle();
    expect(worker(0).fsOps()).toEqual(['stat', 'flush']);
    expect(worker(0).terminated).toBe(false);
    expect(BoundaryWorker.instances).toHaveLength(1);
    worker(0).answer('flush', FLUSHED);
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: false,
      resident: null,
    });
    await serves(sandbox, 1);
    sandbox.dispose();
  });

  it('a Worker that never answers is wedged: disposed at the liveness bound, unflushed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sandbox = await open();
    const restarting = replace(sandbox);
    await vi.advanceTimersByTimeAsync(RESTART_LIVENESS_TIMEOUT_MS - 1);
    expect(worker(0).terminated).toBe(false);
    expect(BoundaryWorker.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(worker(0).fsOps()).toEqual(['stat']);
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: true,
      resident: null,
    });
    await serves(sandbox, 1);
    // Reported once: the next restart over an answered flush is clean.
    const next = replace(sandbox);
    await idle();
    worker(1).answer('stat', { ok: true, value: DIR });
    await idle();
    worker(1).answer('flush', FLUSHED);
    await expect(replaced(2, next)).resolves.toEqual({ unflushedWrites: false, resident: null });
    sandbox.dispose();
  });

  it('storage gets the total bound counted from the call, then unflushed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sandbox = await open();
    const restarting = replace(sandbox);
    // A late but live answer does not restart the storage clock.
    await vi.advanceTimersByTimeAsync(RESTART_LIVENESS_TIMEOUT_MS - 1);
    worker(0).answer('stat', { ok: true, value: DIR });
    await vi.advanceTimersByTimeAsync(RESTART_FLUSH_TIMEOUT_MS - RESTART_LIVENESS_TIMEOUT_MS);
    expect(worker(0).fsOps()).toEqual(['stat', 'flush']);
    expect(worker(0).terminated).toBe(false);
    expect(BoundaryWorker.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: true,
      resident: null,
    });
    await serves(sandbox, 1);
    sandbox.dispose();
  });

  it('the bounds are the documented numbers', () => {
    expect([RESTART_LIVENESS_TIMEOUT_MS, RESTART_FLUSH_TIMEOUT_MS]).toEqual([1_000, 30_000]);
  });

  it('a flush that reports failed persistence is unflushed at once', async () => {
    const sandbox = await open();
    const restarting = replace(sandbox);
    await idle();
    worker(0).answer('stat', { ok: true, value: DIR });
    await idle();
    worker(0).answer('flush', {
      ok: false,
      error: {
        name: 'SandboxPersistenceError',
        message: 'OPFS persistence failed (1 unhealed): /a: timed out',
        effects: { applied: 'yes', persistence: 'failed' },
      },
    });
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: true,
      resident: null,
    });
    sandbox.dispose();
  });

  it('busy (an owned op refuses fs): disposed at once, unflushed, no flush asked', async () => {
    const sandbox = await open();
    const restarting = replace(sandbox);
    await idle();
    worker(0).answer('stat', BUSY);
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: true,
      resident: null,
    });
    expect(worker(0).fsOps()).toEqual(['stat']);
    sandbox.dispose();
  });

  it('busy at the flush (an op claimed the realm after the probe) is unflushed', async () => {
    const sandbox = await open();
    const restarting = replace(sandbox);
    await idle();
    worker(0).answer('stat', { ok: true, value: DIR });
    await idle();
    worker(0).answer('flush', BUSY);
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: true,
      resident: null,
    });
    sandbox.dispose();
  });

  it('a second restart during the wait rejects busy; the next one flushes the replacement', async () => {
    const sandbox = await open();
    const first = replace(sandbox);
    await expect(replace(sandbox)).rejects.toMatchObject({
      name: 'SandboxRestartBusyError',
    });
    await idle();
    worker(0).answer('stat', { ok: true, value: DIR });
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(replaced(1, first)).resolves.toEqual({ unflushedWrites: false, resident: null });
    const second = replace(sandbox);
    await idle();
    expect(worker(1).fsOps()).toEqual(['stat']);
    worker(1).answer('stat', { ok: true, value: DIR });
    await idle();
    worker(1).answer('flush', FLUSHED);
    await expect(replaced(2, second)).resolves.toEqual({ unflushedWrites: false, resident: null });
    sandbox.dispose();
  });

  it('a crashed Worker cannot be flushed: replaced at once, unflushed', async () => {
    const sandbox = await open();
    for (const listener of worker(0).listeners.error ?? [])
      listener({ message: 'boom', preventDefault() {} });
    const restarting = replace(sandbox);
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: true,
      resident: null,
    });
    expect(worker(0).fsOps()).toEqual([]);
    await serves(sandbox, 1);
    sandbox.dispose();
  });

  it('restart from an exit-error listener: replaced at once, no liveness wait, unflushed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sandbox = await open();
    let restarting: ReturnType<typeof replace> | undefined;
    sandbox.runtime.on((event) => {
      if (event.type === 'exit' && event.reason === 'error') restarting ??= replace(sandbox);
    });
    for (const listener of worker(0).listeners.error ?? [])
      listener({ message: 'boom', preventDefault() {} });
    if (restarting === undefined) throw new Error('listener did not restart');
    await vi.advanceTimersByTimeAsync(0);
    expect(worker(0).fsOps()).toEqual([]);
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: true,
      resident: null,
    });
    sandbox.dispose();
  });

  it('a flush answered without persistence on disk is unflushed', async () => {
    const sandbox = await open();
    const restarting = replace(sandbox);
    await idle();
    worker(0).answer('stat', { ok: true, value: DIR });
    await idle();
    worker(0).answer('flush', { ok: true, value: { applied: 'yes', persistence: 'unknown' } });
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: true,
      resident: null,
    });
    sandbox.dispose();
  });

  it('dispose during the wait ends the restart without a replacement Worker', async () => {
    const sandbox = await open();
    const restarting = replace(sandbox);
    await idle();
    sandbox.dispose();
    await expect(restarting).rejects.toThrow('Sandbox was disposed during restart');
    expect(worker(0).terminated).toBe(true);
    expect(BoundaryWorker.instances).toHaveLength(1);
  });
});

describe('replacement without a storage wait', () => {
  it("a crashed Worker on memory storage keeps today's report", async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await open();
    for (const listener of worker(0).listeners.error ?? [])
      listener({ message: 'boom', preventDefault() {} });
    const restarting = sandbox.restart({ preview: { src: '' } });
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: false,
      resident: null,
    });
    sandbox.dispose();
  });

  it('memory storage: disposed at once, nothing asked', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await open();
    const restarting = sandbox.restart({ preview: { src: '' } });
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: false,
      resident: null,
    });
    expect(worker(0).fsOps()).toEqual([]);
    sandbox.dispose();
  });

  it('memory storage: a retained beforeStart fs write pending at peer end is unflushed', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await open();
    let retained:
      | Parameters<NonNullable<Parameters<ToolchainSandbox['restart']>[0]['beforeStart']>>[0]
      | undefined;
    const first = sandbox.restart({
      preview: { src: '' },
      beforeStart(fs) {
        retained = fs;
      },
    });
    await expect(replaced(1, first)).resolves.toEqual({ unflushedWrites: false, resident: null });
    if (retained === undefined) throw new Error('beforeStart did not run');
    const write = retained.writeFile('/escaped.txt', 'escaped');
    write.catch(() => {});
    await idle();
    expect(worker(1).fsOps()).toEqual(['writeFile']);
    await expect(replaced(2, sandbox.restart({ preview: { src: '' } }))).resolves.toEqual({
      unflushedWrites: true,
      resident: null,
    });
    await expect(write).rejects.toMatchObject({ name: 'WorkerTerminated' });
    sandbox.dispose();
  });

  it('stopResident() on memory storage: disposed at once, nothing asked', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await open();
    const stopping = sandbox.stopResident();
    await idle();
    expect(worker(0).terminated).toBe(true);
    worker(1).ready();
    await expect(stopping).resolves.toEqual({ unflushedWrites: false, resident: null });
    expect(worker(0).fsOps()).toEqual([]);
    sandbox.dispose();
  });

  it('a stuck command is replaced at once on OPFS: the project replacement asks nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sandbox = await open();
    const run = sandbox.project({ root: '/app' }).run('node spin.js');
    await vi.advanceTimersByTimeAsync(0);
    const request = worker(0).sent.findLast((m) => m.type === 'toolchain');
    if (request?.type !== 'toolchain') throw new Error('no command request');
    worker(0).emit({ type: 'toolchain-command-started', id: request.request.id } as never);
    void run.stop();
    // The thread never answers the Stop: recovery replaces it after the second, no probe first.
    await vi.advanceTimersByTimeAsync(RESTART_LIVENESS_TIMEOUT_MS);
    expect(worker(0).terminated).toBe(true);
    expect(worker(0).fsOps()).toEqual([]);
    worker(1).ready();
    await expect(run.completion).resolves.toMatchObject({
      status: 'cancelled',
      worker: 'replaced',
    });
    sandbox.dispose();
  });

  it('runBin retirement: the host already let the Worker go, replaced at once, nothing asked', async () => {
    const sandbox = await open();
    const run = sandbox.toolchain.runBin({
      cwd: '/app',
      binPath: '/app/node_modules/.bin/tool',
      args: [],
    });
    await idle();
    const request = worker(0).sent.findLast((m) => m.type === 'toolchain');
    if (request?.type !== 'toolchain') throw new Error('no run-bin request');
    // The Worker flushed itself before answering (no-coi-owner-core `runInstalledBin`).
    worker(0).emit({
      type: 'toolchain-result',
      result: {
        id: request.request.id,
        ok: true,
        value: {
          exitCode: 0,
          retire: true,
          activationState: { cwd: '/app', bindings: [], vfsBackend: 'opfs', files: [] },
        },
      },
    } as never);
    await idle();
    expect(worker(0).terminated).toBe(true);
    expect(worker(0).fsOps()).toEqual([]);
    worker(1).ready();
    await idle();
    const restore = worker(1).sent.findLast((m) => m.type === 'toolchain');
    if (restore?.type !== 'toolchain') throw new Error('no restore request');
    worker(1).emit({
      type: 'toolchain-result',
      result: { id: restore.request.id, ok: true },
    } as never);
    await expect(run).resolves.toEqual({ exitCode: 0 });
    await serves(sandbox, 1);
    sandbox.dispose();
  });
});

describe('replacements of the two kinds do not overlap (OPFS)', () => {
  it('a startBin answered during the stopResident() wait is stopped too: no later relaunch', async () => {
    const sandbox = await open();
    const starting = sandbox.toolchain.startBin({
      cwd: '/app',
      binPath: '/app/node_modules/.bin/tool',
      args: [],
      port: 5193,
    });
    await idle();
    const launch = worker(0).sent.findLast((m) => m.type === 'toolchain');
    if (launch?.type !== 'toolchain') throw new Error('no start-bin request');
    const stopping = sandbox.stopResident();
    await idle();
    // The launch finished first; the probe then finds the realm free.
    worker(0).emit({
      type: 'toolchain-result',
      result: { id: launch.request.id, ok: true, value: { port: 5193 } },
    } as never);
    // Launched before the stop ended it: the caller gets its resident.
    await expect(starting).resolves.toEqual({ port: 5193, previewUrl: '/preview/5193/' });
    worker(0).answer('stat', { ok: true, value: DIR });
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(replaced(1, stopping)).resolves.toEqual({
      unflushedWrites: false,
      resident: null,
    });
    const restarting = sandbox.restart({ preview: { src: '' } });
    await idle();
    worker(1).answer('stat', { ok: true, value: DIR });
    await idle();
    worker(1).answer('flush', FLUSHED);
    await idle();
    worker(2).ready();
    await idle();
    const relaunched = worker(2).sent.some(
      (m) => m.type === 'toolchain' && m.request.op === 'start-bin',
    );
    expect(relaunched).toBe(false);
    await expect(restarting).resolves.toEqual({ unflushedWrites: false, resident: null });
    sandbox.dispose();
  });

  it('stopResident() during a restart() wait rejects busy; the restart still flushes', async () => {
    const sandbox = await open();
    const restarting = sandbox.restart({ preview: { src: '' } });
    await expect(sandbox.stopResident()).rejects.toMatchObject({ name: 'SandboxRestartBusyError' });
    await idle();
    worker(0).answer('stat', { ok: true, value: DIR });
    await idle();
    expect(worker(0).fsOps()).toEqual(['stat', 'flush']);
    worker(0).answer('flush', FLUSHED);
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: false,
      resident: null,
    });
    sandbox.dispose();
  });

  it('restart() during a stopResident() wait rejects busy; the stop still flushes', async () => {
    const sandbox = await open();
    const stopping = sandbox.stopResident();
    await expect(sandbox.restart({ preview: { src: '' } })).rejects.toMatchObject({
      name: 'SandboxRestartBusyError',
    });
    await idle();
    worker(0).answer('stat', { ok: true, value: DIR });
    await idle();
    expect(worker(0).fsOps()).toEqual(['stat', 'flush']);
    worker(0).answer('flush', FLUSHED);
    await expect(replaced(1, stopping)).resolves.toEqual({
      unflushedWrites: false,
      resident: null,
    });
    sandbox.dispose();
  });
});

describe('a start whose port the Service Worker has not read yet', () => {
  let unread: MessagePort[];
  beforeEach(() => {
    BoundaryWorker.backend = 'memory';
    unread = [];
    const controller = {
      postMessage(message: { type: string }, transfer?: [MessagePort]) {
        if (message.type === SW_PING && transfer) unread.push(transfer[0]);
      },
    };
    const serviceWorker = Object.assign(new EventTarget(), { controller });
    vi.stubGlobal('navigator', { serviceWorker });
  });
  const launch = (index: number) =>
    worker(index).sent.findLast((m) => m.type === 'toolchain' && m.request.op === 'start-bin');
  const listens = async (index: number) => {
    await vi.waitFor(() => expect(launch(index)).toBeDefined());
    const message = launch(index);
    if (message?.type !== 'toolchain') throw new Error('no start-bin request');
    worker(index).emit({
      type: 'toolchain-result',
      result: { id: message.request.id, ok: true, value: { port: 5193 } },
    } as never);
    await idle();
  };
  const starting = async () => {
    const sandbox = await open();
    const started = sandbox.toolchain.startBin({
      cwd: '/app',
      binPath: '/app/node_modules/.bin/tool',
      args: [],
      port: 5193,
    });
    const outcome = started.then(
      (value: unknown) => value,
      (error: Error) => error.name,
    );
    await listens(0);
    expect(unread).toHaveLength(1);
    return { sandbox, outcome };
  };

  it('fails with dispose()', async () => {
    const { sandbox, outcome } = await starting();
    sandbox.dispose();
    await expect(outcome).resolves.toBe('WorkerTerminated');
  });

  it('fails with restart(), whose own start has the URL', async () => {
    const { sandbox, outcome } = await starting();
    const preview = { src: '' };
    const restarting = sandbox.restart({ preview });
    await vi.waitFor(() => expect(BoundaryWorker.instances).toHaveLength(2));
    await expect(outcome).resolves.toBe('WorkerTerminated');
    worker(1).ready();
    await listens(1);
    expect(preview.src).toBe('');
    for (const port of unread) port.postMessage('read');
    await expect(restarting).resolves.toMatchObject({ resident: { port: 5193 } });
    expect(preview.src).toBe('/preview/5193/?riftyRestart=1');
    sandbox.dispose();
  });

  it('dispose() during the restart: it fails and leaves `preview.src` alone', async () => {
    const { sandbox } = await starting();
    const preview = { src: '' };
    const restarting = sandbox.restart({ preview }).then(
      () => 'done',
      (error: Error) => error.name,
    );
    await vi.waitFor(() => expect(BoundaryWorker.instances).toHaveLength(2));
    worker(1).ready();
    await listens(1);
    sandbox.dispose();
    await expect(restarting).resolves.toBe('WorkerTerminated');
    expect(preview.src).toBe('');
  });
});
