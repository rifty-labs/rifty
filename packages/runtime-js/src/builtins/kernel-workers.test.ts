/** `child_process` in a realm whose entry did not bring the code for kernel Workers (a fresh module graph). */
import { realmRecord } from '@riftydev/io';
import type { Buffer } from '@riftydev/io';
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
      Reflect.deleteProperty(realmRecord, key);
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
    for (const method of ['spawnSync', 'execFileSync'] as const)
      for (const file of ['node', '/usr/local/bin/node'])
        expect(() => childProcess[method](file, ['a.js'])).toThrow(
          expect.objectContaining({ feature: `child_process.${method}` }),
        );
    // No shell in this realm: `/bin/sh` is absent, as on a machine without it.
    expect(() => childProcess.execSync('node a.js')).toThrow('spawnSync /bin/sh ENOENT');
  });

  it('a child that named only the kernel Worker URL blocks on its parent', async () => {
    vi.stubGlobal('crossOriginIsolated', true);
    const { kernel, childProcess, groupHooks } = await realm();
    const { encodeSyncChildFrame } = await import('../ipc/sync-child-frame.ts');
    const call = vi.fn(() =>
      encodeSyncChildFrame({
        chunks: [{ fd: 1, bytes: new TextEncoder().encode('child stdout') }],
        end: { pid: 7, status: 0, signal: null },
      }),
    );
    kernel.publishKernelSyncApi({ call, callBinary: () => new Uint8Array() });
    kernel.setKernelWorkerUrl('/kernel.js');
    const { NodeProcess } = await import('./process.ts');
    vi.stubGlobal('process', new NodeProcess());
    expect(groupHooks.kernelWorkers).toBeUndefined();
    expect(new TextDecoder().decode(childProcess.execSync('node a.js'))).toBe('child stdout');
    expect(call).toHaveBeenCalledWith(
      'execSync',
      expect.objectContaining({ file: '/bin/sh', args: ['-c', 'node a.js'] }),
    );
  });

  it('a realm that answers a child without the part names the call to make', async () => {
    const { registerBuiltins, loadBuiltin } = await import('@riftydev/io');
    const { childProcessBuiltins } = await import('./groups/child-process.ts');
    const { kernel } = await realm();
    registerBuiltins([childProcessBuiltins]);
    loadBuiltin('child_process');
    expect(() =>
      kernel.getKernelDispatcher().dispatch({ id: 1, method: 'execSync', payload: null } as never),
    ).toThrow(/kernelWorkers.*configureNodeEntryWorker/su);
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
        payload: { file: 'nope', args: [], cwd: '/', env: {}, output: ['pipe', 'pipe'] },
      };
      const { decodeSyncChildFrame } = await import('../ipc/sync-child-frame.ts');
      const reply = await kernel.getKernelDispatcher().dispatch(request as never);
      expect(decodeSyncChildFrame(reply).end).toMatchObject({ pid: 0, error: 'ENOENT' });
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
    const { execSync } = {} as typeof import('./child_process.ts')['default'];
    expectTypeOf(() => execSync('x')).returns.toEqualTypeOf<Buffer>();
  });
});
