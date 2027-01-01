/**
 * Native OPFS in a Chromium Worker, the replica layout, the realm's own clock: the first sync write of a
 * Worker whose store code has not run, out of stack where the drain makes its save's promise. What is
 * written after it is saved (vfs/opfs-drain-enqueue-out-of-stack-never-settles). On a stubbed disk:
 * `packages/vfs/src/opfs-drain-stack-end.fault.test.ts`.
 */
import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

test('replica: after a first write out of stack at its save, the session is still saved', async ({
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
        worker.postMessage({ namespace: `stack-end-session-${crypto.randomUUID()}` });
      });
    } finally {
      worker.terminate();
    }
  }, `/@fs${process.cwd()}/tests/browser-unit/fixtures/opfs-stack-end-session-worker.ts?worker&url`);
  test.info().annotations.push({ type: 'reached', description: JSON.stringify(result) });
  console.log(JSON.stringify(result));
  // Found: that call's save queued without its settle.
  expect(result.fenced, 'no first write out of stack at its save').toBe('rejects with RangeError');
  expect(result).toMatchObject({ flushed: '0 failures', saved: ['/x', '/later'] });
  for (const reason of result.unhandled as string[]) expect(reason).toContain('call stack');
});
