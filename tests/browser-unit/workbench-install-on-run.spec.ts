import { type Page, expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

async function open(page: Page) {
  await gotoHarness(page);
  return page.evaluateHandle(
    async (lock) => {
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
        packageAcquisition: { registryUrl: '/npm-registry', installOnRun: true },
        storage: { persistence: 'ephemeral' },
      });
      const definition = projects.vite({
        id: 'first-install',
        viteVersion: '7.3.6',
        files: { '/index.html': '<h1>installed</h1>', ...lock },
      });
      let session = await workbench.openProject(definition);
      let output = '';
      function start() {
        output = '';
        const run = session.run();
        const detach = run.terminal.attach((chunk) => {
          output += chunk;
        });
        void run.exited.finally(detach);
        return run;
      }
      let run = start();
      return {
        output: () => output,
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
    registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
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
    expect(first).toContain('$ npm install');
    for (const reopen of [false, true]) {
      await host.evaluate((h, reopen) => h.restart(reopen), reopen);
      expect(await host.evaluate((h) => h.ready())).toContain('installed');
      expect(await host.evaluate((h) => h.output())).not.toContain('npm install');
    }
  } finally {
    await host.evaluate((h) => h.close());
  }
});
