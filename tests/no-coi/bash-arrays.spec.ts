import { build, output, terminal } from '../fixtures/bash-arrays.ts';
import { expect, test } from './fixtures/test.ts';

test('conditional and array arguments in a project command and an npm build without COI', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root, build, terminal }) => {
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
        for (const [file, text] of Object.entries(build)) await project.fs.writeFile(file, text);
        const line = await project.run(terminal).completion;
        const run = await project.run('npm run build').completion;
        return {
          coi: crossOriginIsolated,
          line,
          run,
          file: run.exitCode === 0 ? await project.fs.readFile('build.json', 'utf8') : null,
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd(), build, terminal },
  );
  expect(result.coi).toBe(false);
  expect(result.line).toMatchObject({ exitCode: 0, stdout: 'two words\n' });
  expect(result.run.exitCode, result.run.stderr).toBe(0);
  expect(result.file).toBe(output);
});
