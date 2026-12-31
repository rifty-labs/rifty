/**
 * Acceptance of E07 on native OPFS in a Chromium Worker: a program catches the `RangeError` of a sync
 * write at every distance from the end of its stack and goes on. What the drain threw on is on the disk
 * after the next write, no failure outlives it, and no rejection is left unhandled. Every position and
 * call, on a stubbed disk: `packages/vfs/src/opfs-stack-end.fault.test.ts`.
 */
import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

test('a sync write that ran out of stack inside the OPFS drain is saved by the next one', async ({
  page,
}) => {
  await gotoHarness(page);
  const result = await page.evaluate(async (url) => {
    const module = await import(/* @vite-ignore */ url);
    const worker = new Worker(module.default, { type: 'module' });
    try {
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        worker.onmessage = ({ data }) =>
          data.error ? reject(new Error(data.error)) : resolve(data.result);
        worker.onerror = (event) => reject(new Error(event.message));
        worker.postMessage(`stack-end-${crypto.randomUUID()}`);
      });
    } finally {
      worker.terminate();
    }
  }, `/@fs${process.cwd()}/tests/browser-unit/fixtures/opfs-stack-end-worker.ts?worker&url`);
  test.info().annotations.push({ type: 'reached', description: JSON.stringify(result) });
  expect(result.live).toBeGreaterThan(0); // the sweep reached the drain with the change in memory
  expect(result).toMatchObject({ total: 0, silent: 0, last: true, unhandled: [] });
});
