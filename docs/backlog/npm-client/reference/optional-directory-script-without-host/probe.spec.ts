// Probe, not a lane row (it would pin the gap). Copy to tests/browser-unit/, run
// `PROBE_OUT=<file> pnpm exec playwright test --config playwright.browser-unit.config.ts <it>`: a Workbench opens a Vite
// project whose optional `file:` directory `d` has a script of its own; what its install at open (ensure) leaves.
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

test('an optional directory with a script of its own, at open', async ({ page }) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  const vite = JSON.parse(
    registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev')['/package-lock.json']!,
  );
  const optionalDependencies = { d: 'file:d' };
  const { '': root, ...packages } = vite.packages;
  const lock = {
    ...vite,
    packages: {
      '': { ...root, optionalDependencies },
      d: { name: 'd', version: '1.0.0', hasInstallScript: true },
      'node_modules/d': { resolved: 'd', link: true, optional: true },
      ...packages,
    },
  };
  const own = { name: 'd', version: '1.0.0', scripts: { postinstall: 'echo ran > ran' } };
  const seen = await page.evaluate(
    async ({ files }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects }: typeof import('../../packages/workbench/src/index.ts') =
        await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const workbench = await openWorkbench({
        deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
        packageAcquisition: { registryUrl: '/npm-registry' },
        storage: { persistence: 'ephemeral' },
      });
      try {
        const session = await workbench.openProject(
          projects.vite({ id: 'optional-directory', viteVersion: '7.3.6', files }),
        );
        const has = (path: string) => session.files.readFile(path).then(Boolean, () => false);
        return {
          health: workbench.health.snapshot(),
          vite: await has('/node_modules/vite/package.json'),
          d: await has('/node_modules/d/package.json'),
        };
      } finally {
        await workbench.close();
      }
    },
    {
      files: {
        '/index.html': '<h1>installed</h1>',
        '/package.json': JSON.stringify({ optionalDependencies }),
        '/package-lock.json': JSON.stringify(lock),
        '/d/package.json': JSON.stringify(own),
      },
    },
  );
  writeFileSync(process.env.PROBE_OUT!, `${JSON.stringify(seen, null, 2)}\n`);
  expect(seen.health).toBeDefined();
});
