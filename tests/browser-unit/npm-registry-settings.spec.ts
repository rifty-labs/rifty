import { type Page, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
} from './fixtures.ts';
import {
  type Lines,
  playImageNpm,
  playPrivateRegistry,
} from './fixtures/npm-registry-settings/scenario.ts';

type Host = Partial<Parameters<typeof bootOwner>[1]>;
const opened =
  (page: Page, host: Host) =>
  async (files: Readonly<Record<string, string>>): Promise<Lines> => {
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: 'npm-registry-settings',
      template: 'hidden-empty',
      persistence: 'ephemeral',
      ...host,
    });
    await page.evaluate(
      async ({ url, files }) => {
        const f = await import(/* @vite-ignore */ url);
        for (const [name, text] of Object.entries(files))
          await f.writeProjectText(`/scratch/${name}`, text);
      },
      { url: sealedWorkbenchFixtureUrl, files },
    );
    return async (lines) => {
      const results = [];
      for (const line of lines) results.push(await execLine(page, line));
      return results;
    };
  };

test.afterEach(({ page }) => closeOwner(page));

test('a scope’s own registry: with its key, without CORS, moved, from ~/.npmrc', async ({
  page,
}) => {
  await playPrivateRegistry(page, opened(page, {}));
});

test('npm of the image asks the registry of .npmrc: view, outdated, audit', async ({ page }) => {
  const image = buildNpmImage();
  await page.context().route('**/assets/npm.bin', (route) => route.fulfill({ body: image }));
  const host = {
    npmImageUrl: '/assets/npm.bin',
    npmImageMode: 'fallback' as const,
    registryOrigin: 'https://registry.npmjs.org',
  };
  await playImageNpm(page, opened(page, host));
});
