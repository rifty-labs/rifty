/**
 * Acceptance of E07 on native OPFS in a Chromium Worker: a program catches the `RangeError` of a sync
 * write at every distance from the end of its stack and goes on. A write the drain threw on is on the
 * disk or a failure of `flush()`, the replica saves each with the next write, and no rejection is left
 * unhandled. Every call and position, on a stubbed disk: `packages/vfs/src/opfs-stack-end.fault.test.ts`.
 */
import { expect, test } from '@playwright/test';
import { gotoHarness } from './fixtures.ts';

for (const layout of ['replica', 'files'] as const)
  test(`a sync write that ran out of stack inside the OPFS drain is saved or reported (${layout})`, async ({
    page,
  }) => {
    await gotoHarness(page);
    const result = await page.evaluate(
      async ({ url, layout }) => {
        const module = await import(/* @vite-ignore */ url);
        const worker = new Worker(module.default, { type: 'module' });
        try {
          return await new Promise<Record<string, unknown>>((resolve, reject) => {
            worker.onmessage = ({ data }) =>
              data.error ? reject(new Error(data.error)) : resolve(data.result);
            worker.onerror = (event) => reject(new Error(event.message));
            worker.postMessage({ namespace: `stack-end-${crypto.randomUUID()}`, layout });
          });
        } finally {
          worker.terminate();
        }
      },
      {
        url: `/@fs${process.cwd()}/tests/browser-unit/fixtures/opfs-stack-end-worker.ts?worker&url`,
        layout,
      },
    );
    test.info().annotations.push({ type: 'reached', description: JSON.stringify(result) });
    expect(result.reported).toBeGreaterThan(0); // the sweep met writes the drain never got
    expect(result).toMatchObject({ silent: 0, last: true, unhandled: [] });
    if (layout === 'replica') expect(result).toMatchObject({ lost: 0, total: 0 });
  });
