import { cases, files } from '../fixtures/small-commands.ts';
import { expect, test } from './fixtures/test.ts';

test('no-COI runs npm, Yarn and Next.js build steps and Node children', async ({ page }) => {
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  const results = await page.evaluate(
    async ({ root, files, cases }) => {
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
        for (const [name, text] of Object.entries(files))
          await sandbox.fs.writeFile(`/p/${name}`, text);
        const project = sandbox.project({ root: '/p' });
        const results = [];
        for (const [line] of cases) results.push(await project.run(line).completion);
        return results;
      } finally {
        sandbox.dispose();
      }
    },
    { root, files, cases },
  );
  for (const [i, [line, output]] of cases.entries())
    expect(results[i], line).toMatchObject({
      exitCode: 0,
      stderr: '',
      stdout: expect.stringContaining(output),
    });
});
