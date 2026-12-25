/**
 * ADR-0359 progress over the spaced replica drain (ADR-0643): a flush whose
 * pending ops span more than one batch reports a step before its terminal one.
 * Real OPFS, real clock: a guest burst reaching the 16 MiB capture cap inside
 * the spacing is admitted at once and is in flight when the rest of the burst
 * and the flush arrive — two batch settles, one mid-drain snapshot.
 */
import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

const workspacePath = process.cwd().replaceAll('\\', '/');
const workerModuleUrl = `/@fs${workspacePath}/tests/browser-unit/fixtures/replica-flush-progress-worker.ts?worker&url`;

test('a flush over a replica burst spanning two batches reports a mid-drain step', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  const result = await page.evaluate(async (moduleUrl) => {
    const module = (await import(/* @vite-ignore */ moduleUrl)) as { readonly default: string };
    const worker = new Worker(module.default, { type: 'module' });
    try {
      return await new Promise<{
        snapshots: { persisted: number; total: number }[];
        failures: number;
        sizes: number;
      }>((resolve, reject) => {
        worker.onmessage = ({ data }) =>
          data.ok ? resolve(data.result) : reject(new Error(data.error));
        worker.onerror = (event) => reject(new Error(event.message));
        worker.postMessage({ namespace: `replica-flush-progress-${crypto.randomUUID()}` });
      });
    } finally {
      worker.terminate();
    }
  }, workerModuleUrl);
  expect(result.failures).toBe(0);
  expect(result.sizes).toBe(80);
  // The burst (its mkdir + 64 pieces) settles first, the 16-piece tail behind it.
  expect(result.snapshots).toEqual([
    { persisted: 65, total: 81 },
    { persisted: 81, total: 81 },
  ]);
});
