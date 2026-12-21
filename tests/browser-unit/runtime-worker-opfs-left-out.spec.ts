import { expect, test } from '@playwright/test';

// ADR-0072 2026-12-20: a realm whose starter hands `undefined` runs in memory and says why, even
// with nothing requested of storage (goal I5).
test('a generic runtime worker started without OPFS storage runs in memory with the reason', async ({
  page,
}) => {
  await page.goto('/unit-harness.html');
  const storage = await page.evaluate(
    (url) =>
      new Promise((resolve, reject) => {
        const worker = new Worker(url, { type: 'module' });
        worker.onmessage = (event: MessageEvent<{ type?: string; storage?: unknown }>) => {
          if (event.data.type !== 'left-out-storage') return;
          worker.terminate();
          resolve(event.data.storage);
        };
        worker.onerror = (event) => {
          worker.terminate();
          reject(new Error(event.message));
        };
      }),
    `/@fs${process.cwd()}/tests/browser-unit/fixtures/runtime-worker-opfs-left-out-worker.ts`,
  );
  expect(storage).toEqual({
    backend: 'memory',
    reason: "OPFS storage is not in this sandbox: add the 'opfs' capability",
  });
});
