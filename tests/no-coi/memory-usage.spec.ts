import { expect, test } from './fixtures/test.ts';

test('process.memoryUsage() names why this page cannot measure its tab', async ({ page }) => {
  await page.goto('/no-coi-harness.html');
  const result = await page.evaluate(
    async ({ root }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        serviceWorkerUrl: '/sw.js',
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      try {
        await sandbox.fs.mkdir('/app', { recursive: true });
        await sandbox.fs.writeFile(
          '/app/main.cjs',
          'for (const read of [process.memoryUsage, process.memoryUsage.rss]) try { console.log(read()); } catch (e) { console.log(e.name, e.message); }',
        );
        return await sandbox.project({ root: '/app' }).run('node main.cjs').completion;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/') },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  const why =
    'only Chromium measures a tab, and only from a cross-origin isolated page: serve the page with COOP and COEP headers';
  expect(result.stdout).toBe(
    ['process.memoryUsage', 'process.memoryUsage.rss']
      .map((feature) => `NotImplementedError Not implemented: ${feature} (${why})\n`)
      .join(''),
  );
});
