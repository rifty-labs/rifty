import { filesFor, steps } from '../fixtures/lint-staged.ts';
import { test } from './fixtures/test.ts';

for (const version of [16, 17])
  test(`no-COI husky 9 and lint-staged ${version} preserve partial edits and recover on failure`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    await page.evaluate(
      async ({ root, files, commands }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            registryUrl: '/npm-registry',
          },
        });
        try {
          const project = sandbox.project({ root: '/project' });
          for (const [file, text] of Object.entries(files)) await project.fs.writeFile(file, text);
          for (const [line, code] of commands) {
            const { exitCode, stdout, stderr } = await project.run(line).completion;
            if (exitCode !== code)
              throw new Error(`${line} returned ${exitCode}\n${stdout}${stderr}`);
          }
        } finally {
          sandbox.dispose();
        }
      },
      {
        root: process.cwd().replaceAll('\\', '/'),
        files: filesFor(version),
        commands: steps(false),
      },
    );
  });
