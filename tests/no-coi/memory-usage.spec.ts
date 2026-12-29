import { expect, test } from './fixtures/test.ts';

test('process.memoryUsage() gives NaN on a page that cannot measure its tab', async ({ page }) => {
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
          'console.log(process.memoryUsage(), process.memoryUsage.rss(), JSON.stringify(process.memoryUsage()));',
        );
        return await sandbox.project({ root: '/app' }).run('node main.cjs').completion;
      } finally {
        sandbox.dispose();
      }
    },
    { root: process.cwd().replaceAll('\\', '/') },
  );
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stdout).toBe(`{
  rss: NaN,
  heapTotal: NaN,
  heapUsed: NaN,
  external: NaN,
  arrayBuffers: NaN
} NaN {"rss":null,"heapTotal":null,"heapUsed":null,"external":null,"arrayBuffers":null}
`);
  expect(result.stderr).toBe('');
});
