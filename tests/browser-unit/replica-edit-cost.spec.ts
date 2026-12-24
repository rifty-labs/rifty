import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';
import manifest from './fixtures/tracker-tree-manifest.json' with { type: 'json' };

const workerModuleUrl = `/@fs${process.cwd()}/tests/browser-unit/fixtures/replica-persistence-worker.ts?worker&url`;

interface Work {
  bytes: number;
  treeRewrites: number;
  longestPauseMs: number;
  slowestSaveMs: number;
  medianSaveMs: number;
}

test('250 saves beside an installed tree never write the tree again', async ({ page }) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  const result = await page.evaluate(async (url) => {
    const module = await import(/* @vite-ignore */ url);
    const worker = new Worker(module.default, { type: 'module' });
    try {
      return await new Promise<{
        saves: Work;
        segments: number | null;
        reopenMs: number;
        issue?: string;
        source: string;
        dependency: number;
      }>((resolve, reject) => {
        worker.onmessage = ({ data }) =>
          data.ok ? resolve(data.result) : reject(new Error(data.error));
        worker.onerror = (event) => reject(new Error(event.message));
        worker.postMessage({ kind: 'scale-edit', namespace: crypto.randomUUID() });
      });
    } finally {
      worker.terminate();
    }
  }, workerModuleUrl);
  const { source, ...measured } = result;
  console.log('replica edit cost', JSON.stringify(measured));
  expect(result.issue).toBeUndefined();
  expect(source).toBe('249\n'.repeat(500));
  expect(result.dependency).toBe((manifest.files as [string, number][])[0]?.[1]);
  expect(result.segments).toBeLessThanOrEqual(256);
  expect(result.saves.treeRewrites).toBe(0);
  // 250 saves of 2 kB.
  expect(result.saves.bytes).toBeLessThan(1_000_000);
});
