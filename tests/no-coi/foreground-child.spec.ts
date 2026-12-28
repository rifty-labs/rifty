import {
  checkRuns,
  commands,
  files,
  npmImageUrl,
  origin,
  serveImage,
} from '../fixtures/foreground-child.ts';
import { test } from './fixtures/test.ts';

test('foreground-child inherits output and c8 reports missing coverage', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  await page.goto('/no-coi-harness.html');
  await serveImage(page);
  checkRuns(
    await page.evaluate(
      async ({ root, origin, npmImageUrl, files, commands }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            npmImageUrl,
            registryOrigin: origin,
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const project = sandbox.project({ root: '/app' });
          for (const [name, contents] of Object.entries(files))
            await project.fs.writeFile(name, contents);
          const results = [];
          for (const command of commands) {
            const { exitCode, stdout, stderr } = await project.run(command).completion;
            results.push({ code: exitCode, stdout, stderr });
          }
          return results;
        } finally {
          sandbox.dispose();
        }
      },
      { root: process.cwd(), origin, npmImageUrl, files, commands },
    ),
  );
});
