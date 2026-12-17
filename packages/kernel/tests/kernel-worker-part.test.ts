/** The code that starts kernel Workers comes with their URL; a realm without it says so. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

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
