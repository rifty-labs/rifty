import { HEAP_GUEST, expectWorkerHeaps, pageLimit } from '../fixtures/worker-heap-limit.ts';
import { expect, test } from './fixtures/test.ts';

for (const absent of [false, true]) {
  test(`SDK heap limit in toolchain and nested Workers (memory absent: ${absent})`, async ({
    page,
    browserName,
  }) => {
    await page.goto('/no-coi-harness.html');
    const limit = await pageLimit(page, absent, browserName === 'chromium');
    const result = await page.evaluate(
      async ({ root, source }) => {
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
          await sandbox.fs.writeFile('/app/heap.cjs', source);
          const outcome = await sandbox.project({ root: '/app' }).run('node heap.cjs').completion;
          return { exit: outcome.exitCode, out: outcome.stdout, err: outcome.stderr };
        } finally {
          sandbox.dispose();
        }
      },
      { root: process.cwd().replaceAll('\\', '/'), source: HEAP_GUEST },
    );
    expect(result.exit, result.err).toBe(0);
    expectWorkerHeaps(result.out, limit);
  });
}
