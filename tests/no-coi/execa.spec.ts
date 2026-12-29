import { scenarios } from '../fixtures/execa.ts';
import { expect, test } from './fixtures/test.ts';

for (const { title, files, command, stdout } of scenarios)
  test(`execa ${title} without COI`, async ({ page }) => {
    await page.goto('/no-coi-harness.html');
    const result = await page.evaluate(
      async ({ root, files, command }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const project = sandbox.project({ root: '/app' });
          for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
          const install = await project.run('npm install').completion;
          const run = await project.run(command).completion;
          return { coi: crossOriginIsolated, install, run };
        } finally {
          sandbox.dispose();
        }
      },
      { root: process.cwd(), files, command },
    );
    expect(result.coi).toBe(false);
    expect(result.install.exitCode, result.install.stderr).toBe(0);
    expect(result.run, result.run.stderr).toMatchObject({
      exitCode: 0,
      stdout,
    });
  });
