/**
 * `restart()` waits, bounded, for the old Worker's writes to reach disk before disposing it.
 * `Worker` is the browser boundary and `setTimeout` the page clock (supplied: OS boundary);
 * everything between them and the caller is the product. Real-clock row: tests/no-coi.
 */
import {
  SANDBOX_TOOLCHAIN_PROTOCOL,
  type ToolchainHostMessage,
  type ToolchainWorkerMessage,
} from '@riftydev/runtime-js/internal';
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

describe('restart() storage wait (OPFS)', () => {
  it('disposes the old Worker only after its flush lands', async () => {
    const sandbox = await open();
    const restarting = sandbox.restart({ preview: { src: '' } });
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
    const restarting = sandbox.restart({ preview: { src: '' } });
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
    const next = sandbox.restart({ preview: { src: '' } });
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
    const restarting = sandbox.restart({ preview: { src: '' } });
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
    const restarting = sandbox.restart({ preview: { src: '' } });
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
    const restarting = sandbox.restart({ preview: { src: '' } });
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
    const restarting = sandbox.restart({ preview: { src: '' } });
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
    const first = sandbox.restart({ preview: { src: '' } });
    await expect(sandbox.restart({ preview: { src: '' } })).rejects.toMatchObject({
      name: 'SandboxRestartBusyError',
    });
    await idle();
    worker(0).answer('stat', { ok: true, value: DIR });
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(replaced(1, first)).resolves.toEqual({ unflushedWrites: false, resident: null });
    const second = sandbox.restart({ preview: { src: '' } });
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
    const restarting = sandbox.restart({ preview: { src: '' } });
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
    let restarting: ReturnType<ToolchainSandbox['restart']> | undefined;
    sandbox.runtime.on((event) => {
      if (event.type === 'exit' && event.reason === 'error')
        restarting ??= sandbox.restart({ preview: { src: '' } });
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
    const restarting = sandbox.restart({ preview: { src: '' } });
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
    const restarting = sandbox.restart({ preview: { src: '' } });
    await idle();
    sandbox.dispose();
    await expect(restarting).rejects.toThrow('Sandbox was disposed during restart');
    expect(worker(0).terminated).toBe(true);
    expect(BoundaryWorker.instances).toHaveLength(1);
  });
});

describe('restart() without a storage wait', () => {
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

  it('stopResident() keeps its behaviour: disposed at once, nothing asked', async () => {
    const sandbox = await open();
    const stopping = sandbox.stopResident();
    await idle();
    expect(worker(0).terminated).toBe(true);
    worker(1).ready();
    await expect(stopping).resolves.toEqual({ unflushedWrites: false, resident: null });
    expect(worker(0).fsOps()).toEqual([]);
    sandbox.dispose();
  });
});
