/** `child_process` in a realm whose entry did not bring the code for kernel Workers (a fresh module graph). */
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

async function realm() {
  const kernel = await import('@riftydev/kernel');
  const { default: childProcess } = await import('./child_process.ts');
  const { groupHooks } = await import('../internal/group-hooks.ts');
  return { kernel, childProcess, groupHooks };
}

describe('child_process without the kernel Worker code', () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const key of ['__riftyKernelSyncCall', '__riftyKernelSyncBinaryCall'])
      Reflect.deleteProperty(globalThis, key);
  });

  it.each([
    ['without isolation', false, false, true],
    // Its sync API runs over the Service Worker (`no-coi-child-worker.ts`).
    ['of a child without kernel Workers', false, true, false],
    ['of such a child on an isolated page', true, true, false],
  ])('a realm %s keeps its errors', async (_, isolated, syncApi, kernelUrl) => {
    vi.stubGlobal('crossOriginIsolated', isolated);
    const { kernel, childProcess, groupHooks } = await realm();
    if (syncApi)
      kernel.publishKernelSyncApi({ call: () => null, callBinary: () => new Uint8Array() });
    if (kernelUrl) kernel.setKernelWorkerUrl('/kernel.js');
    expect(groupHooks.kernelWorkers).toBeUndefined();
    expect(() => childProcess.execSync('node a.js')).toThrow(
      /child_process\.execSync.*requires SharedArrayBuffer \+ cross-origin isolation/su,
    );
    expect(() => childProcess.spawnSync('node', ['a.js'], { stdio: 'inherit' })).toThrow(
      /child_process\.spawnSync.*supports COI Node programs with inherited stdio/su,
    );
  });

  it('a realm that starts kernel Workers names the missing part', async () => {
    vi.stubGlobal('crossOriginIsolated', true);
    const { kernel, childProcess } = await realm();
    kernel.setKernelWorkerUrl('/kernel.js');
    for (const call of [
      () => childProcess.execSync('node a.js'),
      () => childProcess.spawnSync('node', ['a.js'], { stdio: 'inherit' }),
    ])
      expect(call).toThrow(/kernelWorkers.*configureNodeEntryWorker/su);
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

  it.each([
    ['before', true],
    ['after', false],
  ])(
    'a program that required child_process %s the part came has its execSync answered',
    async (_, early) => {
      const { registerBuiltins, loadBuiltin } = await import('@riftydev/io');
      const { childProcessBuiltins } = await import('./groups/child-process.ts');
      const { kernel } = await realm();
      const { configureNodeEntryWorker, resetNodeEntryWorkerUrl } = await import(
        './node-entry-url.ts'
      );
      registerBuiltins([childProcessBuiltins]);
      if (early) loadBuiltin('child_process');
      configureNodeEntryWorker('/node.js', { RIFTY_KERNEL_WORKER_URL: '/kernel.js' });
      if (!early) loadBuiltin('child_process');
      const request = {
        id: 1,
        method: 'execSync',
        payload: { cmd: 'ls', opts: { cwd: '/', env: {} } },
      };
      await expect(
        (async () => kernel.getKernelDispatcher().dispatch(request as never))(),
      ).rejects.toMatchObject({ code: 'EUNSUPPORTED' });
      resetNodeEntryWorkerUrl();
    },
  );

  it("a host's own execSync handler, registered after the require, outlives the setter", async () => {
    const { registerBuiltins, loadBuiltin } = await import('@riftydev/io');
    const { childProcessBuiltins } = await import('./groups/child-process.ts');
    const { kernel } = await realm();
    const { configureNodeEntryWorker, resetNodeEntryWorkerUrl } = await import(
      './node-entry-url.ts'
    );
    registerBuiltins([childProcessBuiltins]);
    loadBuiltin('child_process');
    const dispatcher = kernel.getKernelDispatcher();
    dispatcher.register('execSync', () => 'host');
    configureNodeEntryWorker('/node.js', { RIFTY_KERNEL_WORKER_URL: '/kernel.js' });
    expect(dispatcher.dispatch({ id: 1, method: 'execSync', payload: null } as never)).toBe('host');
    resetNodeEntryWorkerUrl();
  });

  it('execSync without an encoding is typed as bytes', () => {
    expectTypeOf<typeof import('./child_process.ts')['default']['execSync']>().toEqualTypeOf<
      typeof import('./child_process-sync.ts')['execSync']
    >();
  });
});
