import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');

// The lines agents type to trim output, in a no-COI project command.
test('no-COI project command: head -N, tail -N, echo "---"', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const outcome = await page.evaluate(async (root) => {
    const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
    const sandbox = await createSandbox({
      requireCrossOriginIsolation: false,
      skipServiceWorker: true,
      storage: { persistence: 'ephemeral' },
      toolchain: {
        workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
      },
    });
    try {
      await sandbox.fs.writeFile('/p/log.txt', '1\n2\n3\n4\n5\n6\n7\n8\n9\n');
      const line = 'head -7 log.txt | tail -2; echo "---"; tail -1 log.txt';
      return await sandbox.project({ root: '/p' }).run(line).completion;
    } finally {
      sandbox.dispose();
    }
  }, root);
  expect(outcome).toMatchObject({ status: 'exited', exitCode: 0, stdout: '6\n7\n---\n9\n' });
});
