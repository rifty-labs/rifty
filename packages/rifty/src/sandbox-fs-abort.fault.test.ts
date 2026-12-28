/**
 * `sandbox.fs` / `project.fs` abort: the caller stops waiting; the sandbox's own bookkeeping of the
 * op (unacknowledged writes, the next restart's `unflushedWrites`) settles as if nobody aborted.
 * `Worker` is the browser boundary; everything between it and the caller is the product.
 */
import type { RuntimeFs } from '@riftydev/runtime-js';
import {
  SANDBOX_TOOLCHAIN_PROTOCOL,
  type ToolchainHostMessage,
  type ToolchainWorkerMessage,
} from '@riftydev/runtime-js/internal';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ToolchainSandbox, createSandbox } from './index.ts';

class BoundaryWorker {
  static instances: BoundaryWorker[] = [];
  readonly listeners: Record<string, ((event: unknown) => void)[]> = { message: [], error: [] };
  readonly sent: ToolchainHostMessage[] = [];
  constructor() {
    BoundaryWorker.instances.push(this);
  }
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners[type]?.push(listener);
  }
  postMessage(message: ToolchainHostMessage): void {
    this.sent.push(structuredClone(message));
  }
  terminate(): void {}
  emit(data: ToolchainWorkerMessage): void {
    for (const listener of this.listeners.message ?? []) listener({ data });
  }
  ready(): void {
    this.emit({ type: 'ready' });
    this.emit({
      type: 'toolchain-ready',
      protocol: SANDBOX_TOOLCHAIN_PROTOCOL,
      vfsBackend: 'memory',
      capabilities: [],
    });
  }
  /** The last data request's correlation id. */
  lastId(): number {
    const message = this.sent.at(-1);
    if (message?.type === 'fs' || message?.type === 'toolchain') return message.request.id;
    throw new Error('Expected a request');
  }
  requests(): number {
    return this.sent.filter((m) => m.type === 'fs' || m.type === 'toolchain').length;
  }
}

beforeEach(() => {
  BoundaryWorker.instances = [];
  vi.stubGlobal('Worker', BoundaryWorker);
});
afterEach(() => vi.unstubAllGlobals());

const idle = () => new Promise((resolve) => setImmediate(resolve));
const latest = () => {
  const worker = BoundaryWorker.instances.at(-1);
  if (worker === undefined) throw new Error('no Worker');
  return worker;
};

async function open(): Promise<ToolchainSandbox> {
  const opening = createSandbox({
    requireCrossOriginIsolation: false,
    skipServiceWorker: true,
    toolchain: { workerUrl: '/toolchain-worker.js' },
  });
  latest().ready();
  return await opening;
}

async function restart(sandbox: ToolchainSandbox) {
  const restarting = sandbox.restart({ preview: { src: '' } });
  await idle();
  latest().ready();
  return await restarting;
}

async function aborted(promise: Promise<unknown>, reason: unknown): Promise<void> {
  const error = await promise.then(
    () => {
      throw new Error('expected AbortError');
    },
    (caught: Error & { code?: string }) => caught,
  );
  expect([error.name, error.code, error.cause]).toEqual(['AbortError', 'ABORT_ERR', reason]);
}

describe('sandbox fs abort', () => {
  it('an aborted signal rejects without sending, on sandbox.fs and project.fs', async () => {
    const sandbox = await open();
    const project = sandbox.project({ root: '/p' });
    const before = latest().requests();
    const controller = new AbortController();
    controller.abort();
    const { signal } = controller;
    for (const fs of [sandbox.fs, project.fs]) {
      for (const call of [
        fs.readFile('a', { signal }),
        fs.readFile('a', { encoding: 'utf8', signal }),
        fs.writeFile('a', 'x', { signal }),
        fs.readdir('.', { signal }),
        fs.stat('a', { signal }),
        fs.mkdir('d', { recursive: true, signal }),
        fs.rename('a', 'b', { signal }),
        fs.rm('a', { recursive: true, signal }),
        fs.flush({ signal }),
      ])
        await aborted(call, signal.reason);
    }
    await idle();
    expect(latest().requests()).toBe(before);
    sandbox.dispose();
  });

  it('sandbox.fs aborted in the same tick as its call: the op was already sent', async () => {
    const sandbox = await open();
    const before = latest().requests();
    const controller = new AbortController();
    const writing = sandbox.fs.writeFile('a', 'x', { signal: controller.signal });
    // Raw fs sends within the call: the abort lands while the Worker holds it.
    expect(latest().requests()).toBe(before + 1);
    controller.abort();
    await aborted(writing, controller.signal.reason);
    expect(await restart(sandbox)).toEqual({ unflushedWrites: true, resident: null });
    sandbox.dispose();
  });

  it('project.fs aborted in the same tick as its call: nothing is sent', async () => {
    const sandbox = await open();
    const project = sandbox.project({ root: '/p' });
    const before = latest().requests();
    const controller = new AbortController();
    const writing = project.fs.writeFile('a', 'x', { signal: controller.signal });
    const reading = project.fs.readFile('a', { signal: controller.signal });
    controller.abort();
    await aborted(writing, controller.signal.reason);
    await aborted(reading, controller.signal.reason);
    await idle();
    expect(latest().requests()).toBe(before);
    expect(await restart(sandbox)).toEqual({ unflushedWrites: false, resident: null });
    sandbox.dispose();
  });

  it('calls made in one tick reach the Worker in call order: toolchain first, then project.fs', async () => {
    const sandbox = await open();
    const project = sandbox.project({ root: '/p' });
    const before = latest().sent.length;
    // No signal: the Worker's busy slot goes to the first sent, the second gets busy.
    const opening = sandbox.toolchain.open({ cwd: '/p' });
    const writing = project.fs.writeFile('a', 'x');
    await idle();
    const ops = latest()
      .sent.slice(before)
      .flatMap((m) => (m.type === 'toolchain' ? [m.request.op] : []));
    expect(ops).toEqual(['open', 'project-fs']);
    opening.catch(() => {});
    writing.catch(() => {});
    sandbox.dispose();
  });

  const mutations = {
    writeFile: (fs: RuntimeFs, signal: AbortSignal) => fs.writeFile('a', 'x', { signal }),
    mkdir: (fs: RuntimeFs, signal: AbortSignal) => fs.mkdir('d', { recursive: true, signal }),
    rename: (fs: RuntimeFs, signal: AbortSignal) => fs.rename('a', 'b', { signal }),
    rm: (fs: RuntimeFs, signal: AbortSignal) => fs.rm('a', { recursive: true, signal }),
    flush: (fs: RuntimeFs, signal: AbortSignal) => fs.flush({ signal }),
  };
  for (const surface of ['sandbox.fs', 'project.fs'] as const)
    for (const [name, mutation] of Object.entries(mutations))
      it(`${surface}.${name} aborted while held rejects now and counts as unacknowledged at restart`, async () => {
        const sandbox = await open();
        const fs = surface === 'sandbox.fs' ? sandbox.fs : sandbox.project({ root: '/p' }).fs;
        const controller = new AbortController();
        const mutating = mutation(fs, controller.signal);
        await idle();
        controller.abort();
        await aborted(mutating, controller.signal.reason);
        expect(await restart(sandbox)).toEqual({ unflushedWrites: true, resident: null });
        sandbox.dispose();
      });

  it("a project mutation's late failed persistence is reported after its abort", async () => {
    const sandbox = await open();
    const project = sandbox.project({ root: '/p' });
    const controller = new AbortController();
    const removing = project.fs.rm('x', { recursive: true, signal: controller.signal });
    await idle();
    const id = latest().lastId();
    controller.abort();
    await aborted(removing, controller.signal.reason);
    latest().emit({
      type: 'toolchain-result',
      result: {
        id,
        ok: true,
        value: {
          fsResult: {
            id,
            ok: false,
            error: {
              name: 'Error',
              message: 'quota',
              effects: { applied: 'yes', persistence: 'failed' },
            },
          },
        },
      },
    });
    await idle();
    expect(await restart(sandbox)).toEqual({ unflushedWrites: true, resident: null });
    sandbox.dispose();
  });

  it('an aborted write that then lands flushed leaves nothing unacknowledged', async () => {
    const sandbox = await open();
    const controller = new AbortController();
    const writing = sandbox.fs.writeFile('/a', 'x', { signal: controller.signal });
    await idle();
    const id = latest().lastId();
    controller.abort();
    await aborted(writing, controller.signal.reason);
    const changed = { at: ['/a'], times: {} };
    latest().emit({ type: 'fs-result', result: { id, ok: true, changed } });
    await idle();
    const restarting = restart(sandbox);
    await idle();
    await idle();
    // In memory storage the next Worker is given what landed.
    expect(latest().sent.at(-1)).toMatchObject({
      type: 'toolchain',
      request: { op: 'restore', input: { files: [{ path: '/a' }] } },
    });
    latest().emit({ type: 'toolchain-result', result: { id: latest().lastId(), ok: true } });
    expect(await restarting).toEqual({ unflushedWrites: false, resident: null });
    sandbox.dispose();
  });

  it('abort, then dispose: no unhandled rejection from the held op', async () => {
    const sandbox = await open();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const controller = new AbortController();
      const reading = sandbox.project({ root: '/p' }).fs.readFile('a', {
        signal: controller.signal,
      });
      await idle();
      controller.abort();
      await aborted(reading, controller.signal.reason);
      sandbox.dispose();
      await idle();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});
