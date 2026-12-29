import { STATFS_PROGRAM, statfsAgrees } from '../fixtures/statfs-program.ts';
import { expect, test } from './fixtures/test.ts';

test('no-COI: fs.statfs is what the browser gives the site, in a program and its child', async ({
  page,
}) => {
  await page.goto('/no-coi-harness.html');
  const { backend, run, estimate } = await page.evaluate(
    async ({ root, program }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        storage: { persistence: 'required' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.mkdir('/app', { recursive: true });
        await sandbox.fs.writeFile('/app/main.cjs', program);
        const run = await sandbox.project({ root: '/app' }).run('node main.cjs').completion;
        return {
          backend: sandbox.vfs.backend,
          run,
          estimate: await navigator.storage.estimate(),
        };
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/'), program: STATFS_PROGRAM },
  );
  expect(backend).toBe('opfs');
  expect(run.exitCode, run.stderr).toBe(0);
  expect(statfsAgrees(run.stdout, estimate), run.stdout + run.stderr).toEqual({
    answers: 3,
    quota: true,
    free: true,
  });
});
