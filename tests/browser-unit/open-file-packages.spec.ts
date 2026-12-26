import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness, sealedWorkbenchFixtureUrl } from './fixtures.ts';
import type * as SealedFixture from './fixtures/sealed-playground-workbench.ts';

const fixtureFile = (name: string) =>
  readFileSync(new URL(`./fixtures/open-file-packages/${name}`, import.meta.url), 'utf8');

// ADR-0645: `node.txt` is live Node v24.16.0's stdout of `main.mjs` over the same lock.
test('write-file-atomic, lowdb, pino and winston rotate files under open descriptors as in Node', async ({
  page,
}) => {
  await gotoHarness(page);
  const result = await page.evaluate(
    async ({ fixtureUrl, main, manifest, lockFile }) => {
      const fixture = (await import(/* @vite-ignore */ fixtureUrl)) as typeof SealedFixture;
      await fixture.openSealedWorkbenchFixture({
        workspaceId: 'open-file-packages',
        persistence: 'ephemeral',
        plan: {
          kind: 'node-cli',
          id: 'scratch',
          starterId: 'open-file-packages',
          templateId: 'open-file-packages-v1',
          files: { '/package.json': manifest, ...lockFile, '/main.mjs': main },
          firstMaterialization: { kind: 'install' },
          entryPath: '/main.mjs',
        },
      });
      try {
        const install = await fixture.executeProjectLine('npm install');
        if (install.exit !== 0) throw new Error(install.out);
        const { exit, out } = await fixture.executeProjectLine('node main.mjs');
        return { exit, out };
      } finally {
        await fixture.closeSealedWorkbenchFixture();
      }
    },
    {
      fixtureUrl: sealedWorkbenchFixtureUrl,
      main: fixtureFile('main.mjs'),
      manifest: readFileSync(
        new URL('../registry-locks/bu-open-file-packages/package.json', import.meta.url),
        'utf8',
      ),
      lockFile: registryLockFile('/package-lock.json', 'bu-open-file-packages'),
    },
  );
  expect(result.out.replaceAll('\r', '')).toBe(fixtureFile('node.txt'));
  expect(result.exit).toBe(0);
});
