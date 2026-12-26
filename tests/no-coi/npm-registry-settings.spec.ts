import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import {
  type Lines,
  playImageNpm,
  playPrivateRegistry,
} from '../browser-unit/fixtures/npm-registry-settings/scenario.ts';
import { type Page, test } from './fixtures/test.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
});

const opened =
  (page: Page, toolchain: Readonly<Record<string, string>>) =>
  async (files: Readonly<Record<string, string>>): Promise<Lines> => {
    await page.goto('/no-coi-harness.html');
    await page.evaluate(
      async ({ root, files, toolchain }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { namespace: 'npm-registry-settings', persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            registryUrl: '/npm-registry',
            ...toolchain,
          },
        });
        const project = sandbox.project({ root: '/app' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        Object.assign(window, { project });
      },
      { root: process.cwd(), files, toolchain },
    );
    return (lines) =>
      page.evaluate(async (lines) => {
        const { project } = window as unknown as {
          project: { run(line: string): { completion: Promise<Record<string, unknown>> } };
        };
        const results = [];
        for (const line of lines) {
          const { exitCode, stdout, stderr, error } = await project.run(line).completion;
          const failure = error ? String((error as Error).message) : '';
          results.push({ exit: (exitCode as number) ?? 1, out: `${stdout}${stderr}${failure}` });
        }
        return results;
      }, lines as string[]);
  };

test('a scope’s own registry: with its key, without CORS, moved, from ~/.npmrc', async ({
  page,
}) => {
  await playPrivateRegistry(page, opened(page, {}));
});

test('npm of the image asks the registry of .npmrc: view, outdated, audit', async ({ page }) => {
  const image = buildNpmImage();
  await page.context().route('**/npm.bin', (route) => route.fulfill({ body: image }));
  const toolchain = {
    npmImageUrl: '/npm.bin',
    npmImageMode: 'fallback',
    registryOrigin: 'https://registry.npmjs.org',
  };
  await playImageNpm(page, opened(page, toolchain));
});
