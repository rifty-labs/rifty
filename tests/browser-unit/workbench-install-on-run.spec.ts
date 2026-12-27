import { type Page, expect, test } from '@playwright/test';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

async function open(page: Page, mode: 'default' | 'defer' | 'fallback' = 'defer') {
  await gotoHarness(page);
  return page.evaluateHandle(
    async ({ lock, mode, registryOrigin }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects }: typeof import('../../packages/workbench/src/index.ts') =
        await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const workbench = await openWorkbench({
        deployment: {
          ...assets,
          serviceWorker: { url: '/sw.js', scope: '/' },
          previewProbeTimeoutMs: 60_000,
        },
        packageAcquisition: {
          registryUrl: '/npm-registry',
          ...(mode === 'default' ? {} : { installOnRun: true as const }),
          ...(mode === 'fallback' ? { registryOrigin } : {}),
        },
        ...(mode === 'fallback'
          ? { npmImageUrl: '/assets/npm.bin', npmImageMode: 'fallback' as const }
          : {}),
        storage: { persistence: 'ephemeral' },
      });
      const definition = projects.vite({
        id: 'first-install',
        viteVersion: '7.3.6',
        files: { '/index.html': '<h1>installed</h1>', ...lock },
      });
      let session = await workbench.openProject(definition);
      const stamp = async () =>
        new TextDecoder().decode(
          (await session.files.readFile('/node_modules/.rifty-install-stamp.json')).bytes,
        );
      const atOpen = mode === 'default' ? await stamp() : undefined;
      let output = '';
      function start() {
        output = '';
        const run = session.run();
        const detach = run.terminal.attach((chunk) => {
          output += chunk;
        });
        void run.exited.then(detach, detach);
        return run;
      }
      let run = start();
      return {
        atOpen,
        stamp,
        output: () => output,
        interrupt: () => run.signal('SIGINT'),
        exit: () => run.exited,
        readiness: () =>
          run.ready.then(
            () => 'ready',
            () => 'rejected',
          ),
        async damageLockAndReopen() {
          await run.close();
          const path = '/package-lock.json';
          const { version } = await session.files.readFile(path);
          await session.files.writeFile(path, new TextEncoder().encode('<<<<<<< HEAD'), {
            expectedVersion: version,
          });
          await session.close();
          session = await workbench.openProject(definition);
          return new TextDecoder().decode((await session.files.readFile(path)).bytes);
        },
        health: () => workbench.health.snapshot(),
        async ready() {
          const { url } = await run.ready;
          return (await fetch(url)).text();
        },
        async restart(reopen: boolean) {
          await run.close();
          if (reopen) {
            await session.close();
            session = await workbench.openProject(definition);
          }
          run = start();
        },
        close: () => workbench.close(),
      };
    },
    {
      lock: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
      mode,
      registryOrigin: new URL(registryUpstream({})).origin,
    },
  );
}

test('first registry install streams in the run terminal once across restart and reopen', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const host = await open(page);
  try {
    expect(await host.evaluate((h) => h.ready())).toContain('installed');
    const first = await host.evaluate((h) => h.output());
    expect(first).toMatch(/\$ npm install[\s\S]*npm: installed [1-9]\d* package\(s\)[\s\S]*VITE/);
    const stamp = await host.evaluate((h) => h.stamp());
    for (const reopen of [false, true]) {
      await host.evaluate((h, reopen) => h.restart(reopen), reopen);
      expect(await host.evaluate((h) => h.ready())).toContain('installed');
      expect(await host.evaluate((h) => h.output())).not.toMatch(/npm install|npm: installed/);
      expect(await host.evaluate((h) => h.stamp())).toBe(stamp);
    }
    expect(await host.evaluate((h) => h.damageLockAndReopen())).toBe('<<<<<<< HEAD');
    expect(await host.evaluate((h) => h.health())).toMatchObject({
      disposition: 'degraded',
      issues: [{ scope: 'packages', summary: expect.stringContaining('package-lock.json') }],
    });
  } finally {
    await host.evaluate((h) => h.close());
  }
});

test('omitting installOnRun keeps the install at open', async ({ page }) => {
  const host = await open(page, 'default');
  try {
    expect(await host.evaluate((h) => h.atOpen)).toBeTruthy();
    expect(await host.evaluate((h) => h.ready())).toContain('installed');
    expect(await host.evaluate((h) => h.output())).not.toMatch(/npm install|npm: installed/);
  } finally {
    await host.evaluate((h) => h.close());
  }
});

for (const fault of ['404', 'SIGINT', 'close'] as const) {
  test(`live npm install with a blocked registry request and ${fault}`, async ({ page }) => {
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let refuse = true;
    await page.context().route('**/npm-registry/vite/-/*.tgz', async (route) => {
      if (!refuse) return route.continue();
      held.resolve();
      await release.promise;
      await route.fulfill({ status: 404, body: 'not found' });
    });
    const host = await open(page, fault === '404' ? 'fallback' : 'defer');
    try {
      await held.promise;
      await expect.poll(() => host.evaluate((h) => h.output())).toContain('npm: installing');
      expect(await host.evaluate((h) => h.output())).not.toMatch(/npm: installed|VITE/);
      expect(await host.evaluate((h) => h.health())).toMatchObject({ disposition: 'healthy' });
      if (fault === 'close') {
        await host.evaluate((h) => h.close());
        expect(await host.evaluate((h) => h.exit())).not.toMatchObject({ code: 0 });
        return;
      }
      if (fault === 'SIGINT') {
        await host.evaluate((h) => h.interrupt());
        expect(await host.evaluate((h) => h.exit())).not.toMatchObject({ code: 0 });
        release.resolve();
      } else {
        release.resolve();
        expect(await host.evaluate((h) => h.exit())).toMatchObject({ code: 1 });
        expect(await host.evaluate((h) => h.output())).toContain('404');
      }
      expect(await host.evaluate((h) => h.readiness())).toBe('rejected');
      expect(await host.evaluate((h) => h.output())).not.toContain('VITE');
      refuse = false;
      await host.evaluate((h) => h.restart(false));
      expect(await host.evaluate((h) => h.ready())).toContain('installed');
      expect(await host.evaluate((h) => h.output())).toContain('npm: installed');
    } finally {
      release.resolve();
      await host.evaluate((h) => h.close());
    }
  });
}
