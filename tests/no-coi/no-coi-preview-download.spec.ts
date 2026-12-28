/** `tests/browser-unit/preview-download.spec.ts` without cross-origin isolation, through the SDK. */
import { readFileSync } from 'node:fs';
import { openFrame } from '../browser-unit/fixtures/page-address.ts';
import {
  downloadFiles,
  downloadsOf,
  frameGoes,
  ownTabSaves,
  shopFiles,
  shopSaves,
  withNode,
} from '../fixtures/preview-download.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { type Page, expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const LOCK = 'bu-preview-download';
const PORT = 5173;

async function serve(page: Page, files: Readonly<Record<string, string>>, entry: string) {
  await page.goto('/no-coi-harness.html');
  const sandbox = await page.evaluateHandle(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      for (const [path, text] of Object.entries(files))
        await sandbox.fs.writeFile(`/app/${path}`, text);
      if ('package.json' in files)
        await sandbox.toolchain.install({ cwd: '/app', registryUrl: '/npm-registry' });
      return sandbox;
    },
    {
      root,
      files: {
        ...files,
        'node_modules/.bin/serve': `#!/usr/bin/env node\nimport('../../${entry}');\n`,
      },
    },
  );
  const url: string = await sandbox.evaluate(
    async (sandbox, port) =>
      (
        await sandbox.toolchain.startBin({
          cwd: '/app',
          binPath: '/app/node_modules/.bin/serve',
          args: [String(port)],
          port,
        })
      ).previewUrl,
    PORT,
  );
  return { url, dispose: () => sandbox.evaluate((sandbox) => sandbox.dispose()) };
}

test('a file is saved as from a real Node server, and the page sees no more of it', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const project = await serve(page, downloadFiles, 'server.mjs');
  try {
    await withNode(browser, async ({ rows, port }) => {
      const open = (path: string) => openFrame(page, `${project.url}${path}`, 'program');
      expect(await downloadsOf(page, open, PORT, port)).toEqual(await rows);
      await frameGoes(page, open);
    });
    await ownTabSaves(page, project.url);
  } finally {
    await project.dispose();
  }
});

test('an Express table of orders saves its files, by link and by FileSaver', async ({ page }) => {
  test.setTimeout(180_000);
  const manifest = new URL(`../registry-locks/${LOCK}/package.json`, import.meta.url);
  const project = await serve(
    page,
    {
      'package.json': readFileSync(manifest, 'utf8'),
      ...registryLockFile('package-lock.json', LOCK),
      ...shopFiles,
    },
    'shop.mjs',
  );
  try {
    await shopSaves(page, await openFrame(page, project.url, 'program'));
  } finally {
    await project.dispose();
  }
});
