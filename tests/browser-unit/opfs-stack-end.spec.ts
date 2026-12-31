/**
 * Acceptance of E07's hand-off on native OPFS in a Chromium Worker, the replica layout: a program catches the
 * `RangeError` of a sync write at every distance from the end of its stack and goes on. A write that was
 * offered to the drain and threw is a failure of the next `flush()` or on the disk; the next write saves
 * each and leaves no failure; no rejection is left unhandled. Every call, on a stubbed disk:
 * `packages/vfs/src/opfs-stack-end.fault.test.ts`.
 */
import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

test('a sync write that ran out of stack on its way to the OPFS drain is reported, then saved', async ({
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
  expect(result).toMatchObject({ lost: 0, silent: 0, total: 0, last: true, unhandled: [] });
  expect(result.reported).toBeGreaterThan(0); // the sweep met writes the drain never got
});
