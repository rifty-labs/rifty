import { expect, test } from '@playwright/test';
import type {
  ProcessManager,
  SyncRpcCallerContext,
  WorkerProcessHandle,
} from '../../packages/kernel/src/index.ts';
import { gotoHarness } from './fixtures.ts';

const kernelUrl = `/@fs${process.cwd().replaceAll('\\', '/')}/packages/kernel/src/index.ts`;

for (const phase of ['admission', 'committed', 'writing'] as const) {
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
        let active: Int32Array | undefined;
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
              if (phase === 'writing') {
                // Capture the real child's output state at the Worker boundary.
                const post = Worker.prototype.postMessage;
                Worker.prototype.postMessage = function (message, ...rest: unknown[]) {
                  Worker.prototype.postMessage = post;
                  active = new Int32Array(message.spec.outputState);
                  Reflect.apply(post, this, [message, ...rest]);
                };
                return program("globalThis.__riftyKernelSyncCall('committed',null)");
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
      ${phase === 'writing' ? '' : "process.stdout.write('A');"}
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
        if (phase === 'writing') {
          if (!active) throw Error('missing output state');
          // Strand the first stdout admission. Only an explicit escalation may release it.
          Atomics.store(active, 1, 1);
          parent.kill('SIGTERM');
          events.push(`active-${Atomics.load(active, 1)}`);
          events.push(`escalated-${parent.kill('SIGKILL')}`);
        } else parent.kill('SIGKILL');
        await closed;
        release();
        await done;
        return { events, forged, text, live: manager.list().length, signal: parent.signalCode };
      },
      { url: kernelUrl, phase },
    );
    expect(result.forged).toBe(false);
    expect(result.live).toBe(0);
    if (phase === 'writing') {
      expect(result.signal).toBe('SIGTERM');
      expect(result.text).toBe('');
      expect(result.events).toEqual([
        'launched',
        'spawn: missing physical caller',
        'active-1',
        'escalated-true',
        'child-close',
        'parent-close',
      ]);
      await expect.poll(() => page.workers().length).toBe(0);
      return;
    }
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

test('killing nested borrowers revokes reads before output drain and leaves the parent its tail', async ({
  page,
}) => {
  await gotoHarness(page);
  const result = await page.evaluate(async (url) => {
    const kernel: typeof import('../../packages/kernel/src/index.ts') = await import(
      /* @vite-ignore */ url
    );
    const assetsUrl = '/src/browser-unit/workbench-vite-host-assets.ts';
    const assets = await import(/* @vite-ignore */ assetsUrl);
    kernel.setKernelWorkerUrl(assets.workbenchViteHostAssets.workers.kernel);
    const manager = new kernel.ProcessManager();
    const rpc = kernel.getKernelDispatcher();
    const program = (code: string) => ({
      entry: { kind: 'source' as const, sourceUrl: 'browser-unit://borrow.js', code },
      argv: [],
      env: {},
      cwd: '/',
      stdinMode: 'pull' as const,
    });
    const borrowers: SyncRpcCallerContext[] = [];
    let middle!: { kill(signal: string): boolean };
    let started!: () => void;
    let projected!: () => void;
    const reading = new Promise<void>((resolve) => {
      started = resolve;
    });
    const prefix = new Promise<void>((resolve) => {
      projected = resolve;
    });
    const read = (caller: SyncRpcCallerContext, wait: boolean) =>
      rpc.dispatch(
        {
          method: 'kernel.stdin',
          payload: { op: 'read', length: 1, wait },
        },
        caller,
      );
    rpc.register('park', (_, caller) => {
      if (!caller) throw Error('no leaf');
      borrowers.push(caller);
      const pending = read(caller, true);
      started();
      return pending;
    });
    const signals: unknown[] = [];
    rpc.register('launch', async (role, caller) => {
      if (!caller) throw Error('no caller');
      if (role === 'leaf') borrowers.push(caller);
      const child = await manager.spawnInheritedWorker(caller, String(role), async () =>
        program(
          role === 'middle'
            ? "globalThis.__riftyKernelSyncCall('launch','leaf');process.stdout.write('unexpected')"
            : `const head=globalThis.__riftyKernelSyncCall('kernel.stdin',{op:'read',length:1,wait:true});
          process.stdout.write(String.fromCharCode(...head));
          globalThis.__riftyKernelSyncCall('park',null);
          process.stdout.write('unexpected');`,
        ),
      );
      if (role === 'middle') middle = child;
      return new Promise((resolve) =>
        child.once('close', (_, signal) => {
          signals.push(signal);
          resolve(null);
        }),
      );
    });
    const parent = manager.spawnWorker(
      'parent',
      program(`
      globalThis.__riftyKernelSyncCall('launch','middle');
      for(let i=0;i<2;i++) {
        const b=globalThis.__riftyKernelSyncCall('kernel.stdin',{op:'read',length:8,wait:true});
        process.stdout.write(b.length?String.fromCharCode(...b):'EOF');
      }
    `),
    ) as WorkerProcessHandle;
    let text = '';
    parent.stdout().on('data', (b: Uint8Array) => {
      text += new TextDecoder().decode(b);
      projected();
    });
    const closed = new Promise<void>((resolve) => parent.once('close', () => resolve()));
    parent.stdin().write(Uint8Array.of(80));
    await Promise.all([reading, prefix]);
    middle.kill('SIGTERM');
    parent.stdin().write(Uint8Array.of(65, 66));
    parent.stdin().end();
    const late = borrowers.map((caller) => {
      try {
        return read(caller, false);
      } catch (error) {
        return (error as { code: string }).code;
      }
    });
    await closed;
    return { text, signals, late, code: parent.exitCode, live: manager.list().length };
  }, kernelUrl);
  expect(result).toEqual({
    text: 'PABEOF',
    signals: ['SIGTERM', 'SIGTERM'],
    late: ['EBADF', 'EBADF'],
    code: 0,
    live: 0,
  });
  await expect.poll(() => page.workers().length).toBe(0);
});
