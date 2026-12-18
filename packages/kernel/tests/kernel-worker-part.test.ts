/** The code that starts kernel Workers comes with their URL; a realm without it says so. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('kernel Workers come with their URL', () => {
  beforeEach(() => vi.resetModules());

  it('a manager in a realm that named no URL refuses, and takes no pid', async () => {
    const { ProcessManager } = await import('../src/process-manager.ts');
    const { kernelWorker } = await import('../src/kernel-worker.ts');
    const manager = new ProcessManager();
    expect(kernelWorker.processes).toBeNull();
    const first = manager.spawn('a', () => {});
    expect(() =>
      manager.spawnWorker('node', {
        entry: { kind: 'url', url: '/a.js' },
        argv: [],
        env: {},
        cwd: '/',
      }),
    ).toThrow(/kernel\.spawnWorker.*setKernelWorkerUrl\(\)/su);
    const second = manager.spawn('b', () => {});
    expect(second.pid).toBe(first.pid + 1);
  });

  it('the public setter brings the code, for the manager of the same realm', async () => {
    const { kernelWorker } = await import('../src/kernel-worker.ts');
    const { getKernelWorkerUrl, setKernelWorkerUrl } = await import('../src/index.ts');
    expect([getKernelWorkerUrl(), kernelWorker.processes]).toEqual([null, null]);
    setKernelWorkerUrl('/kernel.js');
    expect(getKernelWorkerUrl()).toBe('/kernel.js');
    expect(kernelWorker.processes?.start).toBeTypeOf('function');
  });
});

describe('a kernel Worker without its bootstrap', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  const load = async (postMessage: unknown) => {
    const listeners: EventListener[] = [];
    vi.stubGlobal('WorkerGlobalScope', class {});
    vi.stubGlobal('postMessage', postMessage);
    vi.stubGlobal('addEventListener', (type: string, listener: EventListener) => {
      if (type === 'message') listeners.push(listener);
    });
    await import('../src/kernel-hooks.ts');
    return listeners;
  };
  const init = { data: { type: 'init', spec: { outputState: 0 } } } as unknown as Event;

  it("refuses the kernel's init, naming the import", async () => {
    const [listener] = await load(() => {});
    expect(() => listener?.(init)).toThrow(/@riftydev\/kernel\/worker-entry/u);
  });

  it("leaves a Service Worker's messages to it: there is no parent to wait", async () => {
    expect(await load(undefined)).toEqual([]);
  });
});
