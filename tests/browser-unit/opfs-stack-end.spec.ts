/**
 * Acceptance of E07 on native OPFS in a Chromium Worker, the per-file layout: a program catches the
 * `RangeError` of a sync write at every distance from the end of its stack and goes on. The drain goes on
 * too: every `flush()` settles, a later write is on the disk, no rejection is left unhandled. That the
 * write that threw is saved or reported: backlog `vfs/opfs-stack-end-memory-ahead`. Every position, both
 * layouts, on a stubbed disk: `packages/vfs/src/opfs-stack-end.fault.test.ts`.
 */
import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

test('a sync write that ran out of stack inside the OPFS drain does not stop it', async ({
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
  expect(result.thrown).toBeGreaterThan(0); // the sweep met the drain
  expect(result).toMatchObject({ last: true, unhandled: [] });
});
