/** `child_process` in a realm whose entry did not bring the code for kernel Workers (a fresh module graph). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function realm() {
  const kernel = await import('@riftydev/kernel');
  const { default: childProcess } = await import('./child_process.ts');
  const { groupHooks } = await import('../internal/group-hooks.ts');
  return { kernel, childProcess, groupHooks };
}

describe('child_process without the kernel Worker code', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => {
    for (const key of ['__riftyKernelSyncCall', '__riftyKernelSyncBinaryCall'])
      Reflect.deleteProperty(globalThis, key);
  });

  it('a realm without isolation keeps its errors', async () => {
    const { childProcess, groupHooks } = await realm();
    expect(groupHooks.kernelWorkers).toBeUndefined();
    expect(() => childProcess.execSync('node a.js')).toThrow(
      /child_process\.execSync.*requires SharedArrayBuffer \+ cross-origin isolation/su,
    );
    expect(() => childProcess.spawnSync('node', ['a.js'], { stdio: 'inherit' })).toThrow(
      /child_process\.spawnSync.*supports COI Node programs with inherited stdio/su,
    );
  });

  it('a kernel Worker realm names the missing part', async () => {
    const { kernel, childProcess } = await realm();
    kernel.publishKernelSyncApi({ call: () => null, callBinary: () => new Uint8Array() });
    expect(() => childProcess.spawnSync('node', ['a.js'], { stdio: 'inherit' })).toThrow(
      /kernelWorkers.*configureNodeEntryWorker/su,
    );
  });

  it('so does one that set the kernel Worker URL', async () => {
    const { kernel, childProcess } = await realm();
    kernel.setKernelWorkerUrl('/kernel.js');
    expect(() => childProcess.execSync('node a.js')).toThrow(
      /kernelWorkers.*configureNodeEntryWorker/su,
    );
  });

  it('naming the node-entry worker brings the part', async () => {
    const { groupHooks } = await realm();
    const { configureNodeEntryWorker, resetNodeEntryWorkerUrl } = await import(
      './node-entry-url.ts'
    );
    configureNodeEntryWorker('/node.js', { RIFTY_KERNEL_WORKER_URL: '/kernel.js' });
    expect(groupHooks.kernelWorkers).toBeDefined();
    resetNodeEntryWorkerUrl();
  });
});
