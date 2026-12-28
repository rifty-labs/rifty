/**
 * A project whose `node_modules` a program emptied, reopened: Run installs again, as `npm install` on
 * Node would find nothing there. Before: the claim the program could not remove skipped the install.
 */
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';
import { WAYS } from './fixtures/npm-tree-removal.ts';

test('a reopened project whose node_modules a program emptied installs on Run', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  const seen = await page.evaluate(
    async ({ lock, clean }) => {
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
        storage: { persistence: 'required' },
      });
      const definition = projects.vite({
        id: 'emptied',
        viteVersion: '7.3.6',
        files: { '/index.html': '<h1>installed</h1>', ...lock },
      });
      const line = async (
        session: Awaited<ReturnType<typeof workbench.openProject>>,
        text: string,
      ) => {
        const terminal = session.terminals.open();
        let out = '';
        const detach = terminal.attach((chunk: string) => {
          out += chunk;
        });
        const exit = await terminal.run(text).exited;
        detach();
        await terminal.close();
        return { code: exit.code, out };
      };
      try {
        let session = await workbench.openProject(definition);
        const install = await line(session, 'npm install');
        const emptied = await line(
          session,
          `node -e "${clean.replaceAll('"', '\\"')}"; echo "exit=$?"; ls -A node_modules`,
        );
        await session.close();
        session = await workbench.openProject(definition);
        const run = session.run();
        let output = '';
        run.terminal.attach((chunk: string) => {
          output += chunk;
        });
        const ready = await Promise.race([
          run.ready.then(async ({ url }: { url: string }) => (await fetch(url)).text()),
          run.exited.then((exit: unknown) => `exited ${JSON.stringify(exit)}`),
        ]);
        await run.close();
        return { install: install.code, emptied: emptied.out, ready, output };
      } finally {
        await workbench.close();
      }
    },
    { lock: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'), clean: WAYS.contents },
  );
  expect(seen.install, JSON.stringify(seen)).toBe(0);
  // As on Node: the program ends well and leaves nothing in node_modules.
  expect(seen.emptied.replace(/\s+$/, ''), JSON.stringify(seen)).toMatch(/exit=0$/);
  expect(seen.ready, seen.output).toContain('installed');
});
