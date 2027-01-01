/**
 * `restart()`, `stopResident()` and `dispose()` wait, bounded, for the old Worker's writes to reach
 * disk before disposing it.
 * `Worker` is the browser boundary and `setTimeout` the page clock (supplied: OS boundary);
 * everything between them and the caller is the product. Real-clock row: tests/no-coi.
 */
import { constants } from 'node:buffer';
import {
  SANDBOX_TOOLCHAIN_PROTOCOL,
  type ToolchainHostMessage,
  type ToolchainWorkerMessage,
} from '@riftydev/runtime-js/internal';
import { SW_PING, SW_PREVIEW_GOODBYE } from '@riftydev/service-worker';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type SandboxDisposeReport, type ToolchainSandbox, createSandbox } from './index.ts';
import { getHandler } from './net.ts';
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
      capabilities: [],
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
  /** The answer of a Worker that ends with it. */
  answerLast(result: typeof FLUSHED | { ok: false; error: unknown }): void {
    const message = this.sent.findLast((m) => m.type === 'fs' && m.request.op === 'flush');
    if (message?.type !== 'fs') throw new Error('no flush request');
    expect(message.request).toMatchObject({ last: true });
    this.emit({
      type: 'fs-result',
      result: { id: message.request.id, ...result } as never,
      ended: true,
    });
  }
}

const DIR = { isFile: false, isDirectory: true, isSymbolicLink: false, size: 0, mode: 0o40755 };
const STOPPED = { ok: true } as const;
const FLUSHED = { ok: true, value: { applied: 'yes', persistence: 'flushed' } } as const;
const BUSY = {
  ok: false,
  error: { name: 'SandboxToolchainBusyError', message: 'runtime fs cannot enter' },
} as const;

const NOT_RUNNING = {
  name: 'WorkerTerminated',
  code: 'RUNTIME_NOT_RUNNING',
  message: 'Runtime is not running',
};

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
    expect(worker(0).fsOps()).toEqual(['stop']);
    // Its program has the same 1 s to finish what it began (ADR-0697).
    expect(worker(0).sent.at(-1)).toMatchObject({
      request: { within: RESTART_LIVENESS_TIMEOUT_MS },
    });
    worker(0).answer('stop', STOPPED);
    await idle();
    expect(worker(0).fsOps()).toEqual(['stop', 'flush']);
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
    expect(worker(0).fsOps()).toEqual(['stop']);
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: true,
      resident: null,
    });
    await serves(sandbox, 1);
    // Reported once: the next restart over an answered flush is clean.
    const next = replace(sandbox);
    await idle();
    worker(1).answer('stop', STOPPED);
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
    worker(0).answer('stop', STOPPED);
    await vi.advanceTimersByTimeAsync(RESTART_FLUSH_TIMEOUT_MS - RESTART_LIVENESS_TIMEOUT_MS);
    expect(worker(0).fsOps()).toEqual(['stop', 'flush']);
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
    worker(0).answer('stop', STOPPED);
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
    worker(0).answer('stop', BUSY);
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: true,
      resident: null,
    });
    expect(worker(0).fsOps()).toEqual(['stop']);
    sandbox.dispose();
  });

  it('busy at the flush (an op claimed the realm after the probe) is unflushed', async () => {
    const sandbox = await open();
    const restarting = replace(sandbox);
    await idle();
    worker(0).answer('stop', STOPPED);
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
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(replaced(1, first)).resolves.toEqual({ unflushedWrites: false, resident: null });
    const second = replace(sandbox);
    await idle();
    expect(worker(1).fsOps()).toEqual(['stop']);
    worker(1).answer('stop', STOPPED);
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
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', { ok: true, value: { applied: 'yes', persistence: 'unknown' } });
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: true,
      resident: null,
    });
    sandbox.dispose();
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
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(replaced(1, stopping)).resolves.toEqual({
      unflushedWrites: false,
      resident: null,
    });
    const restarting = sandbox.restart({ preview: { src: '' } });
    await idle();
    worker(1).answer('stop', STOPPED);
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
    worker(0).answer('stop', STOPPED);
    await idle();
    expect(worker(0).fsOps()).toEqual(['stop', 'flush']);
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
    worker(0).answer('stop', STOPPED);
    await idle();
    expect(worker(0).fsOps()).toEqual(['stop', 'flush']);
    worker(0).answer('flush', FLUSHED);
    await expect(replaced(1, stopping)).resolves.toEqual({
      unflushedWrites: false,
      resident: null,
    });
    sandbox.dispose();
  });
});

/** One rule: `false` only where something vouches for what the resident wrote, or none ran. */
describe('[fault: peer-death] the report after a resident, by storage, by how it is, by call', () => {
  const START = { cwd: '/app', binPath: '/app/node_modules/.bin/tool', args: [], port: 5193 };
  const HOST = '/app/host.txt';
  const PROG = '/app/prog.txt';
  const image = (wrong: Record<string, unknown> = {}) => ({
    cwd: '/app',
    bindings: [],
    vfsBackend: 'memory',
    files: [{ path: PROG, data: new Uint8Array([1]) }],
    directories: ['/app'],
    times: { [PROG]: [1, 1] },
    ...wrong,
  });
  const exited = (activationState?: unknown) =>
    worker(0).emit({
      type: 'toolchain-terminal',
      reason: 'closed',
      exitCode: 0,
      ...(activationState === undefined ? {} : { activationState }),
    } as never);
  const nothing = () => {};
  const states: Record<
    string,
    { start: 'never' | 'sent' | 'listens'; then(): void; memory: boolean; opfs?: boolean }
  > = {
    'never started': { start: 'never', then: nothing, memory: false, opfs: false },
    // OPFS: the launch owns the Worker, its stop is refused.
    launching: { start: 'sent', then: nothing, memory: true, opfs: true },
    'ended before it listened': {
      start: 'sent',
      then: () =>
        worker(0).emit({
          type: 'toolchain-terminal',
          reason: 'closed',
          error: { name: 'SandboxResidentExitError', message: 'exited' },
        } as never),
      memory: true,
      opfs: true,
    },
    running: { start: 'listens', then: nothing, memory: true, opfs: false },
    'ended, its files taken': {
      start: 'listens',
      then: () => exited(BoundaryWorker.backend === 'memory' ? image() : undefined),
      memory: false,
      opfs: true,
    },
    'ended, no files came': { start: 'listens', then: () => exited(), memory: true, opfs: true },
    'ended, a time no restore takes': {
      start: 'listens',
      then: () => exited(image({ times: { [PROG]: [Number.NaN, 1] } })),
      memory: true,
    },
    'ended, a link over a file': {
      start: 'listens',
      then: () => exited(image({ links: [{ path: PROG, target: 'x' }] })),
      memory: true,
    },
    'crashed as it launched': {
      start: 'sent',
      then() {
        for (const listener of worker(0).listeners.error ?? [])
          listener({ message: 'boom', preventDefault() {} });
      },
      memory: true,
      opfs: true,
    },
    crashed: {
      start: 'listens',
      then: () => worker(0).emit({ type: 'toolchain-terminal', reason: 'closed' }),
      memory: true,
      opfs: true,
    },
  };

  beforeEach(() => {
    const controller = {
      postMessage(message: { type: string }, transfer?: [MessagePort]) {
        if (message.type === SW_PING) transfer?.[0].postMessage('read');
      },
    };
    const serviceWorker = Object.assign(new EventTarget(), {
      controller,
      getRegistration: async () => undefined,
    });
    vi.stubGlobal('navigator', { serviceWorker });
  });

  const answerToolchain = (index: number): void => {
    for (const message of worker(index).sent.splice(0)) {
      if (message.type !== 'toolchain') continue;
      const { id, op } = message.request;
      if (op === 'restore') restoredFiles = message.request.input.files.map(({ path }) => path);
      worker(index).emit({
        type: 'toolchain-result',
        result: { id, ok: true, ...(op === 'start-bin' ? { value: { port: 5193 } } : {}) },
      } as never);
    }
  };
  let restoredFiles: string[] = [];
  const prepared = async (start: 'never' | 'sent' | 'listens') => {
    restoredFiles = [];
    const sandbox = await open();
    const write = sandbox.fs.writeFile(HOST, 'host');
    await idle();
    worker(0).answer('writeFile', {
      ok: true,
      changed: { at: [HOST], times: {} },
    } as never);
    await write;
    if (start === 'never') return sandbox;
    void sandbox.toolchain.startBin(START).catch(() => {});
    await idle();
    if (start === 'listens') answerToolchain(0);
    await idle();
    return sandbox;
  };
  /** The old Worker's answers on OPFS, the new one's readiness and answers, till the call settles. */
  const settle = async <T>(call: Promise<T>, launching: boolean): Promise<T> => {
    let over = false;
    const done = call.finally(() => {
      over = true;
    });
    let opened = false;
    const answered = new Set<string>();
    while (!over) {
      await idle();
      for (const op of ['stop', 'flush'])
        if (worker(0).fsOps().includes(op) && !answered.has(op)) {
          answered.add(op);
          if (op === 'stop') worker(0).answer(op, launching ? BUSY : STOPPED);
          else worker(0).answer(op, FLUSHED);
        }
      if (BoundaryWorker.instances.length < 2) continue;
      if (!opened) worker(1).ready();
      opened = true;
      answerToolchain(1);
    }
    return await done;
  };
  const calls = {
    'stopResident()': (sandbox: ToolchainSandbox) => sandbox.stopResident(),
    'restart()': (sandbox: ToolchainSandbox) => sandbox.restart({ preview: { src: '' } }),
    'dispose()': (sandbox: ToolchainSandbox) => sandbox.dispose(),
  };

  for (const backend of ['memory', 'opfs'] as const)
    for (const [state, { start, then, ...unflushed }] of Object.entries(states)) {
      if (unflushed[backend] === undefined) continue; // OPFS: the end frame carries no files
      for (const [name, call] of Object.entries(calls))
        it(`${backend}: ${state}: ${name}`, async () => {
          BoundaryWorker.backend = backend;
          const sandbox = await prepared(start);
          then();
          await idle(); // a start that failed is told to its caller first
          const report = await settle<{ unflushedWrites: boolean }>(
            call(sandbox),
            state === 'launching',
          );
          expect(report.unflushedWrites).toBe(unflushed[backend]);
          if (backend === 'memory' && name !== 'dispose()') {
            // One the page's check refuses never takes the place of its own.
            expect(restoredFiles).toEqual(state === 'ended, its files taken' ? [PROG] : [HOST]);
            // The loss is told once.
            if (name === 'stopResident()') {
              const again = sandbox.stopResident();
              await idle();
              worker(2).ready();
              await idle();
              answerToolchain(2);
              await expect(again).resolves.toEqual({ unflushedWrites: false, resident: null });
            }
          }
          sandbox.dispose();
        });
    }

  it('memory: files the check refuses are told on stderr, before the exit', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await prepared('listens');
    const seen: unknown[] = [];
    sandbox.runtime.on((event) => seen.push(event));
    exited(image({ times: { [PROG]: [Number.NaN, 1] } }));
    expect(seen).toEqual([
      {
        type: 'stderr',
        chunk:
          '[rifty] the files it wrote are not kept: resident recovery state times of /app/prog.txt must be two finite numbers\n',
      },
      { type: 'exit', reason: 'exited', exitCode: 0 },
    ]);
    sandbox.dispose();
  });

  it('memory: a refusal whose text is too long to tell still ends with the exit', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await prepared('listens');
    const seen: unknown[] = [];
    sandbox.runtime.on((event) => seen.push(event));
    const path = `/${'x'.repeat(constants.MAX_STRING_LENGTH - 70)}`;
    exited(image({ times: { [path]: [Number.NaN, 1] } }));
    expect(seen).toEqual([
      { type: 'stderr', chunk: '[rifty] the files it wrote are not kept: unknown error\n' },
      { type: 'exit', reason: 'exited', exitCode: 0 },
    ]);
    await expect(sandbox.dispose()).resolves.toEqual({ unflushedWrites: true });
  });

  it('memory: a second startBin refused beside a running server leaves its report', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await prepared('listens');
    const second = sandbox.toolchain.startBin(START);
    await idle();
    const sent = worker(0).sent.findLast((m) => m.type === 'toolchain');
    if (sent?.type !== 'toolchain') throw new Error('no start-bin request');
    worker(0).emit({
      type: 'toolchain-result',
      result: {
        id: sent.request.id,
        ok: false,
        error: { name: 'SandboxResidentToolBusyError', message: 'busy' },
      },
    } as never);
    await expect(second).rejects.toMatchObject({ name: 'SandboxResidentToolBusyError' });
    await expect(sandbox.dispose()).resolves.toEqual({ unflushedWrites: true });
  });

  it('memory: a startBin refused by the Worker that ended leaves the report of the files taken', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await prepared('listens');
    exited(image());
    await expect(sandbox.toolchain.startBin(START)).rejects.toMatchObject(NOT_RUNNING);
    await expect(sandbox.dispose()).resolves.toEqual({ unflushedWrites: false });
  });

  it.each(['stopResident()', 'dispose()'] as const)(
    'memory: the start restart() makes ended its Worker: %s reports it',
    async (name) => {
      BoundaryWorker.backend = 'memory';
      const sandbox = await prepared('listens');
      exited(image());
      const restarting = sandbox.restart({ preview: { src: '' } });
      await idle();
      worker(1).ready();
      await idle();
      answerToolchain(1); // the restore
      await vi.waitFor(() =>
        expect(worker(1).sent.at(-1)).toMatchObject({ request: { op: 'start-bin' } }),
      );
      worker(1).emit({
        type: 'toolchain-terminal',
        reason: 'closed',
        error: { name: 'SandboxResidentExitError', message: 'exited' },
      } as never);
      await expect(restarting).rejects.toMatchObject({ name: 'SandboxResidentExitError' });
      const report = calls[name](sandbox);
      if (name === 'stopResident()') {
        await idle();
        worker(2).ready();
        await idle();
        answerToolchain(2);
      }
      await expect(report).resolves.toMatchObject({ unflushedWrites: true });
      sandbox.dispose();
    },
  );

  it('memory: a startBin during restart() is refused and leaves nothing to vouch for', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await prepared('never');
    const restarting = calls['restart()'](sandbox);
    await expect(sandbox.toolchain.startBin(START)).rejects.toMatchObject({
      name: 'SandboxRestartBusyError',
    });
    await expect(settle(restarting, false)).resolves.toEqual({
      unflushedWrites: false,
      resident: null,
    });
    await expect(sandbox.dispose()).resolves.toEqual({ unflushedWrites: false });
  });

  it.each(['runBin', 'project command'])(
    "memory: a %s keeps main's report, its own rules apart",
    async (kind) => {
      BoundaryWorker.backend = 'memory';
      const sandbox = await prepared('never');
      worker(0).sent.length = 0;
      const { port: _, ...bin } = START;
      const ran =
        kind === 'runBin'
          ? sandbox.toolchain.runBin(bin)
          : sandbox.project({ root: '/app' }).run('node a.js').completion;
      await idle();
      const sent = worker(0).sent.findLast((m) => m.type === 'toolchain');
      if (sent?.type !== 'toolchain') throw new Error('no request');
      const command = {
        status: 'exited',
        exitCode: 0,
        effects: { applied: 'unknown', persistence: 'memory' },
      };
      worker(0).emit({
        type: 'toolchain-result',
        result: {
          id: sent.request.id,
          ok: true,
          value: kind === 'runBin' ? { exitCode: 0 } : { command },
        },
      } as never);
      await expect(ran).resolves.toMatchObject({ exitCode: 0 });
      await expect(sandbox.dispose()).resolves.toEqual({ unflushedWrites: false });
    },
  );

  /** Two calls in one tick: how each ends is its own. */
  const both = async (first: typeof START) => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await prepared('never');
    worker(0).sent.length = 0;
    const calls = [first, START].map((input) =>
      sandbox.toolchain.startBin(input).then(
        () => 'started',
        (error: Error) => error.name,
      ),
    );
    await idle();
    return { sandbox, calls };
  };
  const refuseAll = () => {
    for (const message of worker(0).sent.splice(0))
      if (message.type === 'toolchain')
        worker(0).emit({
          type: 'toolchain-result',
          result: {
            id: message.request.id,
            ok: false,
            error: { name: 'SandboxToolchainBusyError', message: 'busy' },
          },
        } as never);
  };
  it('memory: a startBin the page refuses leaves the report of the one beside it', async () => {
    const { sandbox, calls } = await both({ ...START, port: 0 });
    answerToolchain(0);
    expect(await Promise.all(calls)).toEqual([expect.stringMatching(/Error$/), 'started']);
    await expect(sandbox.dispose()).resolves.toEqual({ unflushedWrites: true });
  });
  it('memory: two startBin the Worker refuses leave nothing to vouch for', async () => {
    const { sandbox, calls } = await both(START);
    refuseAll();
    expect(await Promise.all(calls)).toEqual(Array(2).fill('SandboxToolchainBusyError'));
    await expect(sandbox.dispose()).resolves.toEqual({ unflushedWrites: false });
  });
  it('memory: a first startBin from the exit listener of a crash leaves nothing to vouch for', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await prepared('never');
    let start: Promise<unknown> = Promise.resolve();
    sandbox.runtime.on((event) => {
      if (event.type === 'exit') start = sandbox.toolchain.startBin(START);
    });
    for (const listener of worker(0).listeners.error ?? [])
      listener({ message: 'boom', preventDefault() {} });
    await expect(start).rejects.toMatchObject(NOT_RUNNING);
    await expect(sandbox.dispose()).resolves.toEqual({ unflushedWrites: false });
  });
  it('memory: a second startBin under way as the files are taken leaves their report', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await prepared('listens');
    const second = sandbox.toolchain.startBin(START);
    await idle();
    exited(image());
    await expect(second).rejects.toMatchObject({ name: 'WorkerTerminated' });
    await expect(sandbox.dispose()).resolves.toEqual({ unflushedWrites: false });
  });

  it('memory: a startBin refused before its program ran leaves nothing to vouch for', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await prepared('sent');
    const sent = worker(0).sent.findLast((m) => m.type === 'toolchain');
    if (sent?.type !== 'toolchain') throw new Error('no start-bin request');
    worker(0).emit({
      type: 'toolchain-result',
      result: {
        id: sent.request.id,
        ok: false,
        error: { name: 'SandboxToolchainBusyError', message: 'busy' },
      },
    } as never);
    await idle();
    await expect(sandbox.dispose()).resolves.toEqual({ unflushedWrites: false });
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
    const serviceWorker = Object.assign(new EventTarget(), {
      controller,
      getRegistration: async () => undefined,
    });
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

  it.each(['startBin', 'restart'])(
    'dispose() as the port is read: %s fails and leaves `preview.src` alone',
    async (kind) => {
      const { sandbox, outcome } = await starting();
      const preview = { src: '' };
      let pending: Promise<unknown> = outcome;
      if (kind === 'restart') {
        pending = sandbox.restart({ preview }).then(
          () => 'done',
          (error: Error) => error.message,
        );
        await vi.waitFor(() => expect(BoundaryWorker.instances).toHaveLength(2));
        worker(1).ready();
        await listens(1);
      }
      sandbox.runtime.on((event) => {
        if (event.type === 'ports' && event.ports.length > 0)
          queueMicrotask(() => void sandbox.dispose());
      });
      worker(kind === 'restart' ? 1 : 0).emit({ type: 'toolchain-ports', ports: [5193] });
      for (const port of unread) port.postMessage('read');
      await expect(pending).resolves.toBe(
        kind === 'restart' ? 'Sandbox was disposed during restart' : 'Error',
      );
      expect(preview.src).toBe('');
    },
  );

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

type DisposeReport = SandboxDisposeReport;
/** `dispose()` as the user decided it (2026-12-26): a report once the Worker is let go. */
const dispose = (sandbox: ToolchainSandbox): Promise<DisposeReport> => sandbox.dispose();
const WORKER_DISPOSED = {
  name: 'WorkerTerminated',
  message: 'Worker was disposed',
  effects: { applied: 'unknown', persistence: 'unknown' },
};

describe('dispose() storage wait (OPFS)', () => {
  it('lets the Worker go after its flush lands; what a caller saw on main stays synchronous', async () => {
    const sandbox = await open();
    const seen: string[] = [];
    sandbox.runtime.on((event) => seen.push(event.type));
    const evaluating = sandbox.runtime.eval('1');
    const reading = sandbox.fs.readFile('/a.txt', 'utf8');
    const disposing = dispose(sandbox);
    expect(sandbox.runtime.isReady()).toBe(false);
    expect(() => sandbox.project({ root: '/app' })).toThrow('Sandbox is disposed');
    await expect(sandbox.runtime.eval('2')).rejects.toThrow('Sandbox is disposed');
    // In-flight calls settle as on main, before any answer, though the Worker still runs.
    await expect(evaluating).rejects.toMatchObject(WORKER_DISPOSED);
    await expect(reading).rejects.toMatchObject(WORKER_DISPOSED);
    expect(worker(0).terminated).toBe(false);
    expect(worker(0).fsOps().at(-1)).toBe('stop');
    worker(0).emit({ type: 'stdout', chunk: 'late\n' });
    worker(0).answer('stop', STOPPED);
    await idle();
    expect(worker(0).fsOps().slice(-2)).toEqual(['stop', 'flush']);
    expect(worker(0).terminated).toBe(false);
    worker(0).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: false });
    expect(worker(0).terminated).toBe(true);
    expect(seen).toEqual([]);
    expect(BoundaryWorker.instances).toHaveLength(1);
  });

  it('a sandbox.fs write in flight rejects with unknown effects at once and is reported', async () => {
    const sandbox = await open();
    const writing = sandbox.fs.writeFile('/a.txt', 'A');
    const disposing = dispose(sandbox);
    await expect(writing).rejects.toMatchObject(WORKER_DISPOSED);
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
  });

  it('a second dispose() returns the same wait; nothing is asked twice', async () => {
    const sandbox = await open();
    const first = dispose(sandbox);
    expect(dispose(sandbox)).toBe(first);
    expect(sandbox.runtime.dispose()).toBe(first);
    await idle();
    expect(worker(0).fsOps()).toEqual(['stop']);
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(first).resolves.toEqual({ unflushedWrites: false });
  });

  it('a Worker that never answers is let go at exactly the liveness bound, unflushed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sandbox = await open();
    const disposing = dispose(sandbox);
    await vi.advanceTimersByTimeAsync(RESTART_LIVENESS_TIMEOUT_MS - 1);
    expect(worker(0).terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(worker(0).terminated).toBe(true);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
  });

  it('storage gets exactly the total bound from the call, then unflushed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sandbox = await open();
    const disposing = dispose(sandbox);
    await vi.advanceTimersByTimeAsync(RESTART_LIVENESS_TIMEOUT_MS - 1);
    worker(0).answer('stop', STOPPED);
    await vi.advanceTimersByTimeAsync(RESTART_FLUSH_TIMEOUT_MS - RESTART_LIVENESS_TIMEOUT_MS);
    expect(worker(0).fsOps()).toEqual(['stop', 'flush']);
    expect(worker(0).terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(worker(0).terminated).toBe(true);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
  });

  it('a flush that reports failed persistence: let go at once, unflushed', async () => {
    const sandbox = await open();
    const disposing = dispose(sandbox);
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', {
      ok: false,
      error: {
        name: 'SandboxPersistenceError',
        message: 'OPFS persistence failed (1 unhealed): /a: timed out',
        effects: { applied: 'yes', persistence: 'failed' },
      },
    });
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    expect(worker(0).terminated).toBe(true);
  });

  it('busy (an owned op refuses fs): let go at once, unflushed, no flush asked', async () => {
    const sandbox = await open();
    const disposing = dispose(sandbox);
    await idle();
    worker(0).answer('stop', BUSY);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    expect(worker(0).fsOps()).toEqual(['stop']);
    expect(worker(0).terminated).toBe(true);
  });

  it('a Worker crashing during the wait is let go at once, unflushed', async () => {
    const sandbox = await open();
    const disposing = dispose(sandbox);
    await idle();
    expect(worker(0).terminated).toBe(false);
    for (const listener of worker(0).listeners.error ?? [])
      listener({ message: 'boom', preventDefault() {} });
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    expect(worker(0).terminated).toBe(true);
  });

  it('a Worker closing itself during the wait (toolchain-terminal) is let go at once, unflushed', async () => {
    const sandbox = await open();
    const disposing = dispose(sandbox);
    await idle();
    expect(worker(0).fsOps()).toEqual(['stop']);
    worker(0).emit({ type: 'toolchain-terminal' } as never);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    expect(worker(0).terminated).toBe(true);
  });

  it('a startBin answered in the tick of dispose(): it rejects; no preview is mounted after the teardown', async () => {
    const sandbox = await open();
    const starting = sandbox.toolchain.startBin({
      cwd: '/app',
      binPath: '/app/node_modules/.bin/tool',
      args: [],
      port: 5197,
    });
    await idle();
    const launch = worker(0).sent.findLast((m) => m.type === 'toolchain');
    if (launch?.type !== 'toolchain') throw new Error('no start-bin request');
    worker(0).emit({
      type: 'toolchain-result',
      result: { id: launch.request.id, ok: true, value: { port: 5197 } },
    } as never);
    const disposing = dispose(sandbox);
    await expect(starting).rejects.toThrow('Sandbox is disposed');
    // The page's preview table: nothing mounted for the disposed sandbox.
    expect(getHandler(5197)).toBeNull();
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: false });
  });

  it('a project command at dispose(): its outcome as on main, at the termination; it does not hold the wait', async () => {
    const sandbox = await open();
    const run = sandbox.project({ root: '/app' }).run('node spin.js');
    await idle();
    const request = worker(0).sent.findLast((m) => m.type === 'toolchain');
    if (request?.type !== 'toolchain') throw new Error('no command request');
    worker(0).emit({ type: 'toolchain-command-started', id: request.request.id } as never);
    let terminatedAtCompletion: boolean | undefined;
    const completion = run.completion.then((outcome) => {
      terminatedAtCompletion = worker(0).terminated;
      return outcome;
    });
    const disposing = dispose(sandbox);
    await idle();
    // 'terminated' is Stop's promise (sandbox-project.ts): the outcome waits for the disposal.
    expect(terminatedAtCompletion).toBeUndefined();
    // Only the disposal lets the Worker go: here when the probe is refused busy.
    worker(0).answer('stop', BUSY);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    await expect(completion).resolves.toMatchObject({
      status: 'failed',
      exitCode: null,
      effects: { applied: 'unknown', persistence: 'unknown' },
      worker: 'terminated',
      error: { name: 'WorkerTerminated', message: 'Worker was disposed' },
    });
    expect(terminatedAtCompletion).toBe(true);
  });

  it.each(['opfs', 'memory'] as const)(
    'a project command cut by dispose() is unflushed, its files on disk or not (%s)',
    async (backend) => {
      BoundaryWorker.backend = backend;
      const sandbox = await open();
      void sandbox.project({ root: '/app' }).run('node server.js');
      await idle();
      const disposing = dispose(sandbox);
      await idle();
      if (backend === 'opfs') {
        worker(0).answer('stop', STOPPED);
        await idle();
        worker(0).answer('flush', FLUSHED);
      }
      await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    },
  );

  it('a command refused before it was sent is no write: flushed', async () => {
    const sandbox = await open();
    const run = sandbox.project({ root: '/app' }).run('oops\0');
    const disposing = dispose(sandbox);
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: false });
    await expect(run.completion).resolves.toMatchObject({ effects: { applied: 'no' } });
  });

  it('run.stop() while its Worker is flushed for dispose(): cancelled', async () => {
    const sandbox = await open();
    const run = sandbox.project({ root: '/app' }).run('node server.js');
    await idle();
    const request = worker(0).sent.findLast((m) => m.type === 'toolchain');
    if (request?.type !== 'toolchain') throw new Error('no command request');
    worker(0).emit({ type: 'toolchain-command-started', id: request.request.id } as never);
    const disposing = dispose(sandbox);
    await idle();
    const stopped = run.stop();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    await expect(stopped).resolves.toMatchObject({ status: 'cancelled', worker: 'terminated' });
  });

  it("a stuck command's replacement that fails, not disposed: the command ends 'terminated'", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sandbox = await open();
    const run = sandbox.project({ root: '/app' }).run('node spin.js');
    await idle();
    const request = worker(0).sent.findLast((m) => m.type === 'toolchain');
    if (request?.type !== 'toolchain') throw new Error('no command request');
    worker(0).emit({ type: 'toolchain-command-started', id: request.request.id } as never);
    const completion = run.stop();
    await vi.advanceTimersByTimeAsync(RESTART_LIVENESS_TIMEOUT_MS);
    expect(worker(0).terminated).toBe(true);
    // The replacement crashes while it boots: the restart rejects, not because of a disposal.
    for (const listener of worker(1).listeners.error ?? [])
      listener({ message: 'boom', preventDefault() {} });
    await expect(completion).resolves.toMatchObject({ worker: 'terminated' });
  });

  it("dispose() from the exit listener of a stuck command's replacement: the command ends at the termination", async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const sandbox = await open();
    const run = sandbox.project({ root: '/app' }).run('node spin.js');
    await idle();
    const request = worker(0).sent.findLast((m) => m.type === 'toolchain');
    if (request?.type !== 'toolchain') throw new Error('no command request');
    worker(0).emit({ type: 'toolchain-command-started', id: request.request.id } as never);
    let disposing: Promise<DisposeReport> | undefined;
    sandbox.runtime.on((event) => {
      if (event.type === 'exit' && event.reason === 'reset') disposing ??= dispose(sandbox);
    });
    let terminatedAtCompletion: boolean | undefined;
    const completion = run.stop().then((outcome) => {
      terminatedAtCompletion = worker(0).terminated;
      return outcome;
    });
    // Stop is never answered: the stuck thread's recovery replaces the Worker, terminate-first.
    await vi.advanceTimersByTimeAsync(RESTART_LIVENESS_TIMEOUT_MS);
    if (disposing === undefined) throw new Error('no replacement began');
    expect(worker(0).terminated).toBe(false);
    expect(terminatedAtCompletion).toBeUndefined();
    worker(0).answer('stop', STOPPED);
    await vi.advanceTimersByTimeAsync(0);
    worker(0).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    // Stopped before the disposal: cancelled, as on main (README).
    await expect(completion).resolves.toMatchObject({ status: 'cancelled', worker: 'terminated' });
    expect(terminatedAtCompletion).toBe(true);
    expect(BoundaryWorker.instances).toHaveLength(1);
  });

  it('a runBin retirement whose restore is pending: the failed replacement does not cut the wait', async () => {
    const sandbox = await open();
    const run = sandbox.toolchain.runBin({
      cwd: '/app',
      binPath: '/app/node_modules/.bin/tool',
      args: [],
    });
    await idle();
    const request = worker(0).sent.findLast((m) => m.type === 'toolchain');
    if (request?.type !== 'toolchain') throw new Error('no run-bin request');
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
    worker(1).ready();
    await idle();
    expect(worker(1).sent.some((m) => m.type === 'toolchain')).toBe(true);
    const disposing = dispose(sandbox);
    await expect(run).rejects.toMatchObject(WORKER_DISPOSED);
    expect(worker(1).terminated).toBe(false);
    worker(1).answer('stop', STOPPED);
    await idle();
    expect(worker(1).terminated).toBe(false);
    worker(1).answer('flush', FLUSHED);
    // true: the retirement marks though its realm flushed (backlog runbin-retirement-clears-unflushed-marker).
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    expect(worker(1).terminated).toBe(true);
    expect(BoundaryWorker.instances).toHaveLength(2);
  });
});

/** What the page does between the old Worker's last answer and its end, failing once armed by `now`. */
const FAILING: Record<
  string,
  () => Promise<{ sandbox: ToolchainSandbox; name: string; now: () => () => void }>
> = {
  'a preview whose service worker refuses the goodbye': async () => {
    let refuses = false;
    const controller = {
      postMessage(message: { type: string }, transfer?: MessagePort[]) {
        if (message.type === SW_PING) transfer?.[0]?.postMessage('read');
        if (message.type === SW_PREVIEW_GOODBYE && refuses)
          throw new DOMException('redundant', 'InvalidStateError');
      },
    };
    const serviceWorker = Object.assign(new EventTarget(), {
      controller,
      getRegistration: async () => undefined,
    });
    vi.stubGlobal('navigator', { serviceWorker });
    const sandbox = await withResident(5198);
    const now = () => {
      refuses = true;
      return () => {
        refuses = false;
        expect(getHandler(5198)).toBeNull();
      };
    };
    return { sandbox, name: 'InvalidStateError', now };
  },
  "no memory for the copy of the project's files": async () => {
    const sandbox = await open();
    const opening = sandbox.toolchain.open({ cwd: '/app' });
    await idle();
    answerToolchain(0, {
      activationState: {
        cwd: '/app',
        bindings: [],
        vfsBackend: 'opfs',
        files: [{ path: '/app/a.txt', data: new Uint8Array(3) }],
      },
    });
    await opening;
    const now = () => {
      const { Uint8Array } = globalThis;
      vi.stubGlobal(
        'Uint8Array',
        class {
          constructor() {
            throw new RangeError('Array buffer allocation failed');
          }
        },
      );
      return () => vi.stubGlobal('Uint8Array', Uint8Array);
    };
    return { sandbox, name: 'RangeError', now };
  },
};

describe.each(replacements)(
  '%s ended the old Worker, the new one is not made (OPFS)',
  (_name, replace) => {
    it('calls are refused at once, and the next restart opens the sandbox again', async () => {
      const sandbox = await open();
      const replacing = replace(sandbox);
      await idle();
      worker(0).answer('stop', STOPPED);
      await idle();
      vi.stubGlobal(
        'Worker',
        class {
          constructor() {
            throw new DOMException('refused by the policy', 'SecurityError');
          }
        },
      );
      worker(0).answer('flush', FLUSHED);
      await expect(replacing).rejects.toMatchObject({ name: 'SecurityError' });
      expect(worker(0).terminated).toBe(true);
      expect(sandbox.runtime.isReady()).toBe(false);
      await expect(sandbox.fs.stat('/')).rejects.toMatchObject(NOT_RUNNING);
      vi.stubGlobal('Worker', BoundaryWorker);
      await replaced(1, sandbox.restart({ preview: { src: '' } }));
      await serves(sandbox, 1);
      sandbox.dispose();
    });
  },
);

describe.each(replacements)(
  'dispose() and %s, the old Worker ended with its flush (OPFS)',
  (_name, replace) => {
    const asked = async () => {
      const sandbox = await open();
      const replacing = replace(sandbox);
      await idle();
      worker(0).answer('stop', STOPPED);
      await idle();
      return { sandbox, replacing };
    };

    it.each([
      ['landed', FLUSHED, false],
      ['failed', { ok: false, error: { name: 'Error', message: 'EIO' } } as const, true],
    ])(
      'its last answer, %s, speaks for the disposal it cut the wait of',
      async (_, answer, unflushedWrites) => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const { sandbox, replacing } = await asked();
        const disposing = dispose(sandbox);
        await expect(replacing).rejects.toThrow('Sandbox was disposed during restart');
        expect(worker(0).fsOps()).toEqual(['stop', 'flush', 'stop']);
        worker(0).answerLast(answer);
        // Its own probe has no answer to come, and waits for none.
        await expect(disposing).resolves.toEqual({ unflushedWrites });
        expect(worker(0).terminated).toBe(true);
        expect(BoundaryWorker.instances).toHaveLength(1);
      },
    );

    it('both flushes on their way: the first answer is the last, and the disposal has it', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { sandbox, replacing } = await asked();
      const disposing = dispose(sandbox);
      await expect(replacing).rejects.toThrow('Sandbox was disposed during restart');
      const first = worker(0).sent.findLast((m) => m.type === 'fs' && m.request.op === 'flush');
      if (first?.type !== 'fs') throw new Error('no flush request');
      worker(0).answer('stop', STOPPED);
      await idle();
      expect(worker(0).fsOps()).toEqual(['stop', 'flush', 'stop', 'flush']);
      worker(0).emit({
        type: 'fs-result',
        result: { id: first.request.id, ...FLUSHED } as never,
        ended: true,
      });
      await expect(disposing).resolves.toEqual({ unflushedWrites: false });
      expect(worker(0).terminated).toBe(true);
    });

    it('dispose() from the exit listener has its answer already', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { sandbox, replacing } = await asked();
      let disposing: Promise<DisposeReport> | undefined;
      sandbox.runtime.on((event) => {
        if (event.type === 'exit') disposing ??= dispose(sandbox);
      });
      worker(0).answerLast(FLUSHED);
      await expect(replacing).rejects.toThrow('Sandbox was disposed during restart');
      await expect(disposing).resolves.toEqual({ unflushedWrites: false });
      expect(worker(0).terminated).toBe(true);
    });

    it('a Worker that runs on is asked again: what it wrote since is not in the first answer', async () => {
      const { sandbox, replacing } = await asked();
      const disposing = dispose(sandbox);
      await expect(replacing).rejects.toThrow('Sandbox was disposed during restart');
      worker(0).answer('flush', FLUSHED);
      await idle();
      expect(await Promise.race([disposing, 'waits'])).toBe('waits');
      worker(0).answer('stop', STOPPED);
      await idle();
      expect(worker(0).fsOps()).toEqual(['stop', 'flush', 'stop', 'flush']);
      worker(0).answer('flush', { ok: false, error: { name: 'Error', message: 'EIO' } });
      await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    });

    describe.each(Object.entries(FAILING))('%s', (_case, arrange) => {
      const fails = async (answer: Parameters<BoundaryWorker['answerLast']>[0]) => {
        const { sandbox, name, now } = await arrange();
        const replacing = replace(sandbox);
        await idle();
        worker(0).answer('stop', STOPPED);
        await idle();
        const over = now();
        worker(0).answerLast(answer);
        await expect(replacing).rejects.toMatchObject({ name });
        over();
        return sandbox;
      };

      it.each([
        ['landed', FLUSHED, false],
        ['failed', { ok: false, error: { name: 'Error', message: 'EIO' } } as const, true],
      ])('the flush %s: dispose() reports just that', async (_, answer, unflushedWrites) => {
        const sandbox = await fails(answer);
        await expect(dispose(sandbox)).resolves.toEqual({ unflushedWrites });
      });

      it('the ended Worker answers nobody, the next restart opens', async () => {
        const sandbox = await fails(FLUSHED);
        expect(sandbox.runtime.isReady()).toBe(false);
        await expect(sandbox.fs.stat('/')).rejects.toMatchObject(NOT_RUNNING);
        const again = sandbox.stopResident();
        await idle();
        worker(1).ready();
        await idle();
        if (worker(1).sent.some((m) => m.type === 'toolchain')) answerToolchain(1); // its restore
        await expect(again).resolves.toEqual({ unflushedWrites: false, resident: null });
        await serves(sandbox, 1);
        sandbox.dispose();
      });
    });
  },
);

describe.each(replacements)('dispose() and %s (OPFS)', (_name, replace) => {
  it('dispose() during its wait: no replacement; dispose flushes the Worker itself', async () => {
    const sandbox = await open();
    const replacing = replace(sandbox);
    await idle();
    expect(worker(0).fsOps()).toEqual(['stop']);
    const disposing = dispose(sandbox);
    await expect(replacing).rejects.toThrow('Sandbox was disposed during restart');
    expect(worker(0).terminated).toBe(false);
    await idle();
    expect(worker(0).fsOps()).toEqual(['stop', 'stop']);
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    // The cut replacement's wait is not a loss: the disposal's own flush landed.
    await expect(disposing).resolves.toEqual({ unflushedWrites: false });
    expect(worker(0).terminated).toBe(true);
    expect(BoundaryWorker.instances).toHaveLength(1);
  });

  it('dispose() during its wait, then the flush fails: unflushed', async () => {
    const sandbox = await open();
    const replacing = replace(sandbox);
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    expect(worker(0).fsOps()).toEqual(['stop', 'flush']);
    const disposing = dispose(sandbox);
    await expect(replacing).rejects.toThrow('Sandbox was disposed during restart');
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', { ok: false, error: { name: 'Error', message: 'EIO' } });
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    expect(worker(0).terminated).toBe(true);
    expect(BoundaryWorker.instances).toHaveLength(1);
  });

  it('called during the dispose() wait it rejects disposed and asks nothing', async () => {
    const sandbox = await open();
    const disposing = dispose(sandbox);
    await expect(replace(sandbox)).rejects.toThrow('Sandbox is disposed');
    await idle();
    expect(worker(0).fsOps()).toEqual(['stop']);
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: false });
    expect(BoundaryWorker.instances).toHaveLength(1);
  });

  it('dispose() from the exit listener of the replacement: no replacement, flushed again', async () => {
    const sandbox = await open();
    let disposing: Promise<DisposeReport> | undefined;
    sandbox.runtime.on((event) => {
      if (event.type === 'exit') disposing ??= dispose(sandbox);
    });
    const replacing = replace(sandbox);
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(replacing).rejects.toThrow('Sandbox was disposed during restart');
    expect(worker(0).terminated).toBe(false);
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: false });
    expect(worker(0).terminated).toBe(true);
    expect(BoundaryWorker.instances).toHaveLength(1);
  });

  it('dispose() while the replacement boots: never-handshaken, let go at once', async () => {
    const sandbox = await open();
    const replacing = replace(sandbox);
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await idle();
    expect(worker(0).terminated).toBe(true);
    const disposing = dispose(sandbox);
    expect(worker(1).terminated).toBe(true);
    await expect(disposing).resolves.toEqual({ unflushedWrites: false });
    // Awaiting its replacement's handshake: the controller's own rejection (README).
    await expect(replacing).rejects.toMatchObject({
      name: 'WorkerTerminated',
      message: 'Worker was disposed',
    });
    expect(worker(1).fsOps()).toEqual([]);
  });
});

describe('dispose() without a storage wait', () => {
  it('memory storage: let go within the call, nothing asked', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await open();
    const disposing = dispose(sandbox);
    expect(worker(0).terminated).toBe(true);
    await expect(disposing).resolves.toEqual({ unflushedWrites: false });
    expect(worker(0).fsOps()).toEqual([]);
  });

  it('memory storage: a sandbox.fs write in flight is unflushed, as restart() reports it', async () => {
    BoundaryWorker.backend = 'memory';
    const sandbox = await open();
    const writing = sandbox.fs.writeFile('/a.txt', 'A');
    const disposing = dispose(sandbox);
    expect(worker(0).terminated).toBe(true);
    await expect(writing).rejects.toMatchObject(WORKER_DISPOSED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
  });

  it('a crashed Worker: let go within the call, unflushed', async () => {
    const sandbox = await open();
    sandbox.runtime.on(() => {});
    for (const listener of worker(0).listeners.error ?? [])
      listener({ message: 'boom', preventDefault() {} });
    const disposing = dispose(sandbox);
    expect(worker(0).terminated).toBe(true);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    expect(worker(0).fsOps()).toEqual([]);
  });

  it('dispose() from the crash listener: let go within the call, unflushed', async () => {
    const sandbox = await open();
    let disposing: Promise<DisposeReport> | undefined;
    sandbox.runtime.on((event) => {
      if (event.type === 'exit' && event.reason === 'error') disposing ??= dispose(sandbox);
    });
    for (const listener of worker(0).listeners.error ?? [])
      listener({ message: 'boom', preventDefault() {} });
    expect(worker(0).terminated).toBe(true);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    expect(worker(0).fsOps()).toEqual([]);
  });
});

describe('dispose(): the Worker, alive for its flush, takes nothing new (OPFS)', () => {
  it('calls made in the same tick, still awaiting readiness: refused as on main, never sent', async () => {
    const sandbox = await open();
    const sentBefore = worker(0).sent.length;
    const running = sandbox.toolchain.runBin({
      cwd: '/app',
      binPath: '/app/node_modules/.bin/tool',
      args: [],
    });
    const writing = sandbox.project({ root: '/app' }).fs.writeFile('/a.txt', 'A');
    const disposing = dispose(sandbox);
    await expect(running).rejects.toMatchObject(NOT_RUNNING);
    await expect(writing).rejects.toMatchObject(NOT_RUNNING);
    expect(worker(0).terminated).toBe(false);
    expect(
      worker(0)
        .sent.slice(sentBefore)
        .map((m) => m.type),
    ).toEqual(['fs']);
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
  });

  it('a beforeStart fs kept past dispose(): refused as on main, never sent', async () => {
    const sandbox = await open();
    let retained:
      | Parameters<NonNullable<Parameters<ToolchainSandbox['restart']>[0]['beforeStart']>>[0]
      | undefined;
    const restarting = sandbox.restart({
      preview: { src: '' },
      beforeStart(fs) {
        retained = fs;
      },
    });
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(replaced(1, restarting)).resolves.toEqual({
      unflushedWrites: false,
      resident: null,
    });
    if (retained === undefined) throw new Error('beforeStart did not run');
    const disposing = dispose(sandbox);
    await expect(retained.writeFile('/after.txt', 'late')).rejects.toMatchObject(NOT_RUNNING);
    expect(worker(1).fsOps()).toEqual(['stop']);
    worker(1).answer('stop', STOPPED);
    await idle();
    worker(1).answer('flush', FLUSHED);
    // The refusal claims unknown effects, as on main: the marker counts it.
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
  });

  it('dispose() inside beforeStart with a write in flight: the restart does not consume its report', async () => {
    const sandbox = await open();
    let disposing: Promise<DisposeReport> | undefined;
    const restarting = sandbox.restart({
      preview: { src: '' },
      async beforeStart(fs) {
        const writing = fs.writeFile('/a.txt', 'A');
        disposing = dispose(sandbox);
        await writing.catch(() => {});
      },
    });
    const restartOutcome = restarting.then(
      () => 'resolved',
      (error: Error) => error.message,
    );
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await idle();
    worker(1).ready();
    await idle();
    // The disposal owns the report: the resumed restart does not answer one.
    await expect(restartOutcome).resolves.toBe('Sandbox was disposed during restart');
    if (disposing === undefined) throw new Error('beforeStart did not run');
    worker(1).answer('stop', STOPPED);
    await idle();
    worker(1).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
  });
});

/** The page's service-worker container: the browser boundary of the child-process bridge. */
class BoundaryContainer {
  readonly messageListeners = new Set<unknown>();
  readonly controller = {
    postMessage(_message: unknown, [port]: MessagePort[]) {
      port?.postMessage({ endpoint: '/__rifty_sync_fs/test' });
    },
  };
  async getRegistration(): Promise<undefined> {
    return undefined;
  }
  addEventListener(type: string, listener: unknown): void {
    if (type === 'message') this.messageListeners.add(listener);
  }
  removeEventListener(type: string, listener: unknown): void {
    if (type === 'message') this.messageListeners.delete(listener);
  }
}

it('dispose() while the replacement connects its children: the bridge is let go (OPFS)', async () => {
  const container = new BoundaryContainer();
  vi.stubGlobal('navigator', { serviceWorker: container });
  const warns: string[] = [];
  const opening = createSandbox(
    { requireCrossOriginIsolation: false, toolchain: { workerUrl: '/toolchain-worker.js' } },
    { registerSw: async () => ({}), logger: { warn: (m: string) => warns.push(m), error() {} } },
  );
  worker(0).ready();
  const sandbox = await opening;
  expect(container.messageListeners.size).toBe(1);
  let disposing: Promise<DisposeReport> | undefined;
  sandbox.runtime.on((event) => {
    if (event.type === 'progress' && event.phase === 'toolchain-ready')
      disposing ??= dispose(sandbox);
  });
  const restarting = sandbox.restart({ preview: { src: '' } });
  await idle();
  worker(0).answer('stop', STOPPED);
  await idle();
  worker(0).answer('flush', FLUSHED);
  await idle();
  worker(1).ready();
  // The disposal owns the Worker: the resumed restart installs no program and answers no report.
  await expect(restarting).rejects.toThrow('Sandbox was disposed during restart');
  expect(worker(1).sent.map((m) => m.type)).not.toContain('toolchain-program');
  if (disposing === undefined) throw new Error('dispose() did not run');
  // No bridge was opened for a disposed sandbox, so none failed to connect.
  expect(container.messageListeners.size).toBe(0);
  expect(warns).toEqual([]);
  worker(1).answer('stop', STOPPED);
  await idle();
  worker(1).answer('flush', FLUSHED);
  await disposing;
  expect(container.messageListeners.size).toBe(0);
  expect(worker(1).sent.map((m) => m.type)).not.toContain('no-coi-child-fs-connect');
});

/** Answers the Worker's latest toolchain request with `value`. */
function answerToolchain(index: number, value?: unknown): void {
  const request = worker(index).sent.findLast((m) => m.type === 'toolchain');
  if (request?.type !== 'toolchain') throw new Error('no toolchain request');
  worker(index).emit({
    type: 'toolchain-result',
    result: { id: request.request.id, ok: true, ...(value === undefined ? {} : { value }) },
  } as never);
}

/** Opens a sandbox whose resident serves `port`, its preview mounted. */
async function withResident(port: number): Promise<ToolchainSandbox> {
  const sandbox = await open();
  const starting = sandbox.toolchain.startBin({
    cwd: '/app',
    binPath: '/app/node_modules/.bin/tool',
    args: [],
    port,
  });
  await idle();
  answerToolchain(0, { port });
  await starting;
  return sandbox;
}

describe('dispose() in the tick a step answers, or around the preview (OPFS)', () => {
  it('the preview is torn within the call', async () => {
    const sandbox = await withResident(5198);
    expect(getHandler(5198)).not.toBeNull();
    const disposing = dispose(sandbox);
    expect(getHandler(5198)).toBeNull();
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: false });
  });

  it('a listener added in the call that disposes hears nothing', async () => {
    const sandbox = await open();
    const heard: string[] = [];
    sandbox.runtime.on((event) => {
      if (event.type !== 'ports') return;
      void dispose(sandbox);
      sandbox.runtime.on((late) => heard.push(late.type));
    });
    worker(0).emit({ type: 'toolchain-ports', ports: [5199] });
    await idle();
    expect(heard).toEqual([]);
  });

  it('a crashed Worker leaves no preview, also of a port it had told', async () => {
    const sandbox = await withResident(5198);
    worker(0).emit({ type: 'toolchain-ports', ports: [5198, 5199] });
    expect([getHandler(5198), getHandler(5199)]).not.toContain(null);
    for (const listener of worker(0).listeners.error ?? [])
      listener({ message: 'boom', preventDefault() {} });
    expect([getHandler(5198), getHandler(5199)]).toEqual([null, null]);
    await dispose(sandbox);
  });

  it('a port its Worker opens during the wait has no preview', async () => {
    const sandbox = await withResident(5198);
    const disposing = dispose(sandbox);
    worker(0).emit({ type: 'toolchain-ports', ports: [5198, 5199] });
    expect([getHandler(5198), getHandler(5199)]).toEqual([null, null]);
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await disposing;
  });

  it("a restart's restore answered in dispose()'s tick: beforeStart is never called", async () => {
    const sandbox = await open();
    const opening = sandbox.toolchain.open({ cwd: '/app' });
    await idle();
    answerToolchain(0, {
      activationState: { cwd: '/app', bindings: [], vfsBackend: 'opfs', files: [] },
    });
    await opening;
    const beforeStart = vi.fn();
    const restarting = sandbox.restart({ preview: { src: '' }, beforeStart });
    const outcome = restarting.then(
      () => 'resolved',
      (error: Error) => error.message,
    );
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await idle();
    worker(1).ready();
    await idle();
    answerToolchain(1);
    const disposing = dispose(sandbox);
    await expect(outcome).resolves.toBe('Sandbox was disposed during restart');
    expect(beforeStart).not.toHaveBeenCalled();
    await idle();
    worker(1).answer('stop', STOPPED);
    await idle();
    worker(1).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: false });
  });

  it('a listener disposing mid-emit: the listeners after it get nothing more', async () => {
    const sandbox = await open();
    let disposing: Promise<DisposeReport> | undefined;
    const later: string[] = [];
    sandbox.runtime.on((event) => {
      if (event.type === 'stdout') disposing ??= dispose(sandbox);
    });
    sandbox.runtime.on((event) => {
      if (event.type === 'stdout') later.push(event.chunk);
    });
    worker(0).emit({ type: 'stdout', chunk: 'x' } as never);
    expect(later).toEqual([]);
    if (disposing === undefined) throw new Error('no dispose');
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: false });
  });

  it('a preview whose src setter disposes: the disposal reports the marker, the restart rejects', async () => {
    const sandbox = await withResident(5200);
    // A write in flight at the restart: the marker the report owes.
    const writing = sandbox.fs.writeFile('/a', 'a').catch(() => undefined);
    let disposing: Promise<DisposeReport> | undefined;
    const preview = {
      set src(_value: string) {
        disposing ??= dispose(sandbox);
      },
      get src() {
        return '';
      },
    };
    const restarting = sandbox.restart({ preview });
    const outcome = restarting.then(
      () => 'resolved',
      (error: Error) => error.message,
    );
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await idle();
    worker(1).ready();
    await idle();
    answerToolchain(1, { port: 5200 });
    await expect(outcome).resolves.toBe('Sandbox was disposed during restart');
    if (disposing === undefined) throw new Error('the setter never ran');
    await idle();
    worker(1).answer('stop', STOPPED);
    await idle();
    worker(1).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: true });
    await writing;
  });

  it("a restart's relaunch answered in dispose()'s tick: no preview is mounted, the restart rejects", async () => {
    const sandbox = await withResident(5199);
    const restarting = sandbox.restart({ preview: { src: '' } });
    const outcome = restarting.then(
      () => 'resolved',
      (error: Error) => error.message,
    );
    await idle();
    worker(0).answer('stop', STOPPED);
    await idle();
    worker(0).answer('flush', FLUSHED);
    await idle();
    expect(getHandler(5199)).toBeNull();
    worker(1).ready();
    await idle();
    answerToolchain(1, { port: 5199 });
    const disposing = dispose(sandbox);
    await expect(outcome).resolves.toBe('Sandbox was disposed during restart');
    expect(getHandler(5199)).toBeNull();
    await idle();
    worker(1).answer('stop', STOPPED);
    await idle();
    worker(1).answer('flush', FLUSHED);
    await expect(disposing).resolves.toEqual({ unflushedWrites: false });
  });
});

it('dispose() lets the child bridge go within the call (OPFS)', async () => {
  const container = new BoundaryContainer();
  vi.stubGlobal('navigator', { serviceWorker: container });
  const opening = createSandbox(
    { requireCrossOriginIsolation: false, toolchain: { workerUrl: '/toolchain-worker.js' } },
    { registerSw: async () => ({}), logger: { warn() {}, error() {} } },
  );
  worker(0).ready();
  const sandbox = await opening;
  expect(container.messageListeners.size).toBe(1);
  const disposing = dispose(sandbox);
  expect(container.messageListeners.size).toBe(0);
  expect(worker(0).terminated).toBe(false);
  await idle();
  worker(0).answer('stop', STOPPED);
  await idle();
  worker(0).answer('flush', FLUSHED);
  await expect(disposing).resolves.toEqual({ unflushedWrites: false });
});
