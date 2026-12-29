/** `tests/browser-unit/preview-page-sw.spec.ts` without cross-origin isolation, through the SDK. */
import { readFileSync } from 'node:fs';
import {
  appFiles,
  pageServer,
  proveAbsent,
  proveHarmless,
  proveMocks,
} from '../fixtures/preview-page-sw.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { type Page, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

async function openProject(page: Page, files: Record<string, string>, packages = true) {
  const project = packages
    ? {
        '/package.json': readFileSync(
          new URL('../registry-locks/nocoi-preview-page-sw/package.json', import.meta.url),
          'utf8',
        ),
        ...registryLockFile('/package-lock.json', 'nocoi-preview-page-sw'),
      }
    : {};
  const sandbox = await page.evaluateHandle(
    async ({ root, files, packages }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          registryUrl: '/npm-registry',
        },
      });
      for (const [path, text] of Object.entries(files))
        await sandbox.fs.writeFile(`/app${path}`, text);
      // Not `toolchain.install`: it runs no scripts, and MSW has one.
      for (const line of packages ? ['npm install', 'npx msw init public --no-save'] : []) {
        const { exitCode, stderr } = await sandbox.project({ root: '/app' }).run(line).completion;
        if (exitCode !== 0) throw new Error(`${line}: ${stderr}`);
      }
      return sandbox;
    },
    { root, files: { ...project, ...files }, packages },
  );
  const bin = (name: string) => `/app/node_modules/.bin/${name}`;
  return {
    serve: (name: string, args: string[], port: number): Promise<string> =>
      sandbox.evaluate(
        async (sandbox, input) => (await sandbox.toolchain.startBin(input)).previewUrl,
        { cwd: '/app', binPath: bin(name), args, port },
      ),
    dispose: () => sandbox.evaluate((sandbox) => sandbox.dispose()),
  };
}

test('no window of a program has it, and what its pages do by habit harms no preview', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const files = {
    '/server.mjs': pageServer,
    '/node_modules/.bin/server': "#!/usr/bin/env node\nimport('../../server.mjs');\n",
  };
  const project = await openProject(page, files, false);
  try {
    const url = await project.serve('server', ['5173'], 5173);
    await test.step('absent', () => proveAbsent(page, url));
    await test.step('harmless', () => proveHarmless(page, url));
  } finally {
    await project.dispose();
  }
});

// Vite 7 here, and no `vite-plugin-pwa`: its build needs a Worker (`npm-client/no-coi-rollup-plugin-terser`).
test('MSW mocks a Vite and React page as its documentation says', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/no-coi-harness.html');
  const project = await openProject(page, appFiles);
  try {
    await proveMocks(page, await project.serve('vite', [], 5173));
  } finally {
    await project.dispose();
  }
});
