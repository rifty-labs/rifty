import { expect, test } from '@playwright/test';
import type {
  ProcessManager,
  SyncRpcCallerContext,
  WorkerProcessHandle,
} from '../../packages/kernel/src/index.ts';
import { gotoHarness } from './fixtures.ts';

const kernelUrl = `/@fs${process.cwd().replaceAll('\\', '/')}/packages/kernel/src/index.ts`;

for (const phase of ['admission', 'committed'] as const) {
  test(`inherited Worker retirement during ${phase}`, async ({ page }) => {
    await gotoHarness(page);
    const result = await page.evaluate(
      async ({ url, phase }) => {
        const kernel: typeof import('../../packages/kernel/src/index.ts') = await import(
          /* @vite-ignore */ url
        );
        const assetsUrl = '/src/browser-unit/workbench-vite-host-assets.ts';
        const assets = await import(/* @vite-ignore */ assetsUrl);
        kernel.setKernelWorkerUrl(assets.workbenchViteHostAssets.workers.kernel);
        const rpc = kernel.getKernelDispatcher();
        const manager: ProcessManager = new kernel.ProcessManager();
        const program = (code: string) => ({
          entry: { kind: 'source' as const, sourceUrl: 'browser-unit://inherit.js', code },
          argv: [],
          stdinMode: 'pull' as const,
          cwd: '/',
          env: {},
        });
        const events: string[] = [];
        let ready!: () => void;
        const reached = new Promise<void>((resolve) => {
          ready = resolve;
        });
        let release!: () => void;
        const barrier = new Promise<void>((resolve) => {
          release = resolve;
        });
        let finished!: () => void;
        const done = new Promise<void>((resolve) => {
          finished = resolve;
        });
        let caller: SyncRpcCallerContext | undefined;
        rpc.register('committed', () => {
          ready();
          return barrier.then(() => null);
        });
        rpc.register('launch', async (_, context) => {
          if (!context) throw Error('no caller');
          caller = context;
          try {
            const child = await manager.spawnInheritedWorker(context, 'inner', async () => {
              if (phase === 'admission') {
                ready();
                await barrier;
              }
              return program(`
          for(let i=0;i<128;i++){ process.stderr.write('B'); process.stdout.write('C'); }
          globalThis.__riftyKernelSyncCall('committed',null);
         `);
            });
            events.push('launched');
            await new Promise<void>((resolve) =>
              child.once('close', () => {
                events.push('child-close');
                resolve();
              }),
            );
          } catch (e) {
            events.push((e as Error).message);
          } finally {
            finished();
          }
          return null;
        });
        const parent = manager.spawnWorker(
          'parent',
          program(`
      process.stdout.write('A');
      globalThis.__riftyKernelSyncCall('launch',null);
      process.stdout.write('unexpected');
    `),
        ) as WorkerProcessHandle;
        let text = '';
        for (const stream of [parent.stdout(), parent.stderr()])
          stream.on('data', (b: Uint8Array) => {
            text += new TextDecoder().decode(b);
          });
        const closed = new Promise<void>((resolve) =>
          parent.once('close', () => {
            events.push('parent-close');
            resolve();
          }),
        );
        await reached;
        let forged = false;
        try {
          await manager.spawnInheritedWorker({ ...caller }, 'forged', async () => {
            forged = true;
            return program('');
          });
        } catch (e) {
          events.push((e as Error).message);
        }
        parent.kill('SIGKILL');
        await closed;
        release();
        await done;
        return { events, forged, text, live: manager.list().length, signal: parent.signalCode };
      },
      { url: kernelUrl, phase },
    );
    expect(result.forged).toBe(false);
    expect(result.live).toBe(0);
    expect(result.signal).toBe('SIGKILL');
    expect(result.text).toBe(phase === 'admission' ? 'A' : `A${'BC'.repeat(128)}`);
    expect(result.events).toEqual(
      phase === 'admission'
        ? ['spawn: missing physical caller', 'parent-close', 'spawn: unavailable physical caller']
        : ['launched', 'spawn: missing physical caller', 'child-close', 'parent-close'],
    );
    await expect.poll(() => page.workers().length).toBe(0);
  });
}
