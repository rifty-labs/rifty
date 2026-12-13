import { expectedDirect, npmDirect } from '../../tools/node-parity-runner/cases/http/npm-direct.ts';
import { expect, test } from './fixtures/test.ts';

test('npm agent reaches its local registry in the project worker', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, code, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        skipServiceWorker: true,
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        const project = sandbox.project({ root: '/npm-direct' });
        for (const [path, contents] of Object.entries(files)) {
          await project.fs.writeFile(path, contents);
        }
        await project.fs.writeFile('direct.cjs', code);
        return await project.run('node direct.cjs').completion;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), ...npmDirect() },
  );
  expect(result).toMatchObject({ status: 'exited', exitCode: 0, stdout: `${expectedDirect}\n` });
});
