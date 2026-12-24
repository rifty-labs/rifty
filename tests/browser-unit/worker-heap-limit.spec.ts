import { expect, test } from '@playwright/test';
import {
  HEAP_FIELDS,
  HEAP_GUEST,
  expectWorkerHeaps,
  expectedFields,
  pageLimit,
} from '../fixtures/worker-heap-limit.ts';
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
      async ({ root, source }) => {
        const { createModuleLoader } = await import(
          `/@fs${root}/packages/runtime-js/src/module-loader/index.ts`
        );
        const { MemoryFsSync } = await import(`/@fs${root}/packages/vfs/src/internal/index.ts`);
        const fs = new MemoryFsSync();
        fs.loadFixture({ '/heap.cjs': source });
        return createModuleLoader(fs).require('/heap.cjs');
      },
      { root: process.cwd().replaceAll('\\', '/'), source: HEAP_FIELDS },
    );
    expect(inPage).toEqual(expectedFields(limit, true));
    await bootOwner(page, {
      workspaceId: 'worker-heap-limit',
      template: 'hidden-empty',
      persistence: 'ephemeral',
    });
    try {
      await writeOwnerFile(page, '/scratch/heap.cjs', HEAP_GUEST);
      const { exit, out } = await execLine(page, 'node heap.cjs');
      expect(exit, out).toBe(0);
      expectWorkerHeaps(out, limit, true);
      await writeOwnerFile(
        page,
        '/scratch/thread.cjs',
        `${HEAP_FIELDS}
        require('node:worker_threads').parentPort.postMessage(fields);`,
      );
      await writeOwnerFile(
        page,
        '/scratch/main.cjs',
        `
        const { Worker } = require('node:worker_threads');
        new Worker('./thread.cjs').on('message', fields => console.log(JSON.stringify(fields)));`,
      );
      const thread = await execLine(page, 'node main.cjs');
      expect(thread.exit, thread.out).toBe(0);
      expect(JSON.parse(thread.out)).toEqual(expectedFields(limit, true));
      if (absent) return;
      // The page may write a new reading between the two calls: read the pair again then.
      await writeOwnerFile(
        page,
        '/scratch/same.cjs',
        `
        const same = () => {
          const heap = require('node:v8').getHeapStatistics();
          const usage = process.memoryUsage();
          return heap.total_heap_size === usage.heapTotal && heap.used_heap_size === usage.heapUsed;
        };
        console.log(same() || same() || same() ? 'same' : 'other');`,
      );
      expect(await execLine(page, 'node same.cjs')).toMatchObject({ exit: 0, out: 'same\n' });
    } finally {
      await closeOwner(page);
    }
  });
}
