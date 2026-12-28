import { driver, onNode, scenarios } from '../browser-unit/fixtures/watch-mode/scenarios.ts';
import { expect, test } from './fixtures/test.ts';

for (const scenario of scenarios(false))
  test(`node --watch does what Node's does: ${scenario}`, async ({ page }) => {
    test.setTimeout(200_000);
    const node = onNode(scenario);
    await page.goto('/no-coi-harness.html');
    const result = await page.evaluate(
      async ({ root, driver, scenario }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const project = sandbox.project({ root: '/app' });
          await project.fs.writeFile('drive.cjs', driver);
          const run = await project.run(`node drive.cjs ${scenario}`).completion;
          return { ...run, coi: crossOriginIsolated };
        } finally {
          await sandbox.dispose();
        }
      },
      { root: process.cwd(), driver: await driver(), scenario },
    );
    expect(result).toMatchObject({ coi: false, exitCode: 0, stderr: '', stdout: await node });
  });
