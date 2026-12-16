import { expect, test } from '@playwright/test';
import { HEAP_GUEST, expectWorkerHeaps, pageLimit } from '../fixtures/worker-heap-limit.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// Exercise the precise reading here and the default (possibly rounded) one in the SDK.
test.use({ launchOptions: { args: ['--enable-precise-memory-info'] } });

for (const absent of [false, true]) {
  test(`Workbench heap limit in page and nested Workers (memory absent: ${absent})`, async ({
    page,
  }) => {
    await gotoHarness(page);
    const limit = await pageLimit(page, absent);
    const inPage = await page.evaluate(
      async (root) => {
        const { createModuleLoader } = await import(
          `/@fs${root}/packages/runtime-js/src/module-loader/index.ts`
        );
        const { MemoryFsSync } = await import(`/@fs${root}/packages/vfs/src/internal/index.ts`);
        const stats = createModuleLoader(new MemoryFsSync()).require('node:v8').getHeapStatistics();
        try {
          return stats.heap_size_limit;
        } catch (error) {
          if (!(error instanceof Error) || error.name !== 'NotImplementedError') throw error;
          return Reflect.get(error, 'feature');
        }
      },
      process.cwd().replaceAll('\\', '/'),
    );
    expect(inPage).toBe(limit ?? 'v8.getHeapStatistics.heap_size_limit');
    await bootOwner(page, {
      workspaceId: 'worker-heap-limit',
      template: 'hidden-empty',
      persistence: 'ephemeral',
    });
    try {
      await writeOwnerFile(page, '/scratch/heap.cjs', HEAP_GUEST);
      const { exit, out } = await execLine(page, 'node heap.cjs');
      expect(exit, out).toBe(0);
      expectWorkerHeaps(out, limit);
    } finally {
      await closeOwner(page);
    }
  });
}
