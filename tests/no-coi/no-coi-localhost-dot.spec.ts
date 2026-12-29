import { localhostDot } from '../fixtures/localhost-dot.ts';
import { expect, test } from './fixtures/test.ts';

// No-COI project command: the twin of browser-unit/localhost-dot.
test('no-COI: `localhost.` is the project to a program', async ({ page }) => {
  const root = process.cwd().replaceAll('\\', '/');
  await page.goto('/no-coi-harness.html');
  const observed = await page.evaluate(
    async ({ root, files }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          registryUrl: '/npm-registry',
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        for (const [path, body] of Object.entries(files))
          await sandbox.fs.writeFile(`/app/${path}`, body);
        const { completion } = sandbox.project({ root: '/app' }).run('node --no-warnings main.cjs');
        const { exitCode, stdout, stderr } = await completion;
        return { exitCode, stdout, stderr };
      } finally {
        sandbox.dispose();
      }
    },
    { root, files: localhostDot.files },
  );
  expect(observed).toEqual({ exitCode: 0, stdout: localhostDot.out, stderr: '' });
});
