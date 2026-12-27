import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import {
  type Lines,
  playImageNpm,
  playPrivateRegistry,
  playProxyOfPage,
  playStoredKey,
} from '../browser-unit/fixtures/npm-registry-settings/scenario.ts';
import { type Page, expect, test } from './fixtures/test.ts';

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
});

const opened =
  (
    page: Page,
    toolchain: Readonly<Record<string, string>>,
    host: Readonly<Record<string, string>> = {},
  ) =>
  async (files: Readonly<Record<string, string>>): Promise<Lines> => {
    await page.goto('/no-coi-harness.html');
    await page.evaluate(
      async ({ root, files, toolchain, host }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: {
            namespace: 'npm-registry-settings',
            persistence: host.persistence ?? 'ephemeral',
          },
          ...(host.vmEngine && { vmEngine: host.vmEngine }),
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            registryUrl: '/npm-registry',
            ...toolchain,
          },
        });
        const project = sandbox.project({ root: '/app' });
        for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
        Object.assign(window, { sandbox, project });
      },
      { root: process.cwd(), files, toolchain, host },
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

test('a proxy at a path of the page gets no key of the page’s host', async ({ page }) => {
  await playProxyOfPage(page, opened(page, {}));
});

test('the browser’s storage has the key in .npmrc alone', async ({ page }) => {
  await playStoredKey(page, opened(page, {}, { persistence: 'required' }), () =>
    page.evaluate(() => (window as unknown as { sandbox: { dispose(): void } }).sandbox.dispose()),
  );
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

test('toolchain.install, first of all, knows the connected registry by its own name', async ({
  page,
}) => {
  const company = 'https://npm.acme.test';
  const asked: string[] = [];
  await page.context().route(`${company}/**`, (route) => {
    asked.push(route.request().url());
    return route.abort();
  });
  await page.context().route('**/npm-registry/**', (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 404 });
  });
  const open = opened(
    page,
    { registryOrigin: company },
    { persistence: 'required', vmEngine: 'quickjs' },
  );
  const lines = await open({
    '.npmrc': `registry=${company}/\n`,
    'package.json': '{"name":"app","version":"1.0.0","dependencies":{"plain":"1.0.0"}}',
  });
  expect(await lines(['true'])).toEqual([{ exit: 0, out: '' }]);
  await page.evaluate(() =>
    (window as unknown as { sandbox: { dispose(): void } }).sandbox.dispose(),
  );
  // Programs wait for the vm engine, an install does not.
  const installed = Promise.withResolvers<void>();
  const held: string[] = [];
  await page.context().route('**/*.wasm*', async (route) => {
    held.push(route.request().url());
    await installed.promise;
    await route.continue();
  });
  try {
    await open({});
    const failure = await page.evaluate(async () => {
      const { sandbox } = window as unknown as {
        sandbox: { toolchain: { install(options: object): Promise<unknown> } };
      };
      return await sandbox.toolchain.install({ cwd: '/app', registryUrl: '/npm-registry' }).then(
        () => 'installed',
        (error: Error) => error.message,
      );
    });
    expect(held).not.toEqual([]);
    expect(failure).toContain('404');
    expect(asked).toEqual(['/npm-registry/plain']);
  } finally {
    installed.resolve();
  }
});
